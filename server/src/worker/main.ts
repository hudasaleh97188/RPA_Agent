import os from 'node:os';
import type pg from 'pg';
import { createPool, migrate } from '../db/index.js';
import { AgentExecutor, DemoExecutor, type Executor } from './executor.js';
import { reapStale, startWorker } from './runner.js';
import { schedulerTick } from './scheduler.js';

export function pickExecutor(name = process.env.EXECUTOR || 'agent'): Executor {
  if (name === 'demo') { console.warn('EXECUTOR=demo: runs are simulated. Do not use in production.'); return new DemoExecutor(); }
  return new AgentExecutor();
}

/** Starts the scheduler, the stale-job reaper and N workers. Returns a stop function. */
export function startPlatform(pool: pg.Pool, opts: { workers?: number; executor?: Executor; tickMs?: number } = {}) {
  const n = opts.workers ?? (Number(process.env.WORKERS) || 2);
  const executor = opts.executor ?? pickExecutor();
  const tick = () => schedulerTick(pool).then((r) => (r.queued || r.missed) && console.log(`scheduler: queued ${r.queued}, missed ${r.missed}`)).catch((e) => console.error('scheduler', e));
  const reap = () => reapStale(pool).catch((e) => console.error('reaper', e));
  tick();
  const timers = [setInterval(tick, opts.tickMs ?? 30_000), setInterval(reap, 60_000)];
  const stops = Array.from({ length: n }, (_, i) => startWorker(pool, executor, { id: `${os.hostname()}-w${i + 1}` }));
  console.log(`platform: scheduler and ${n} worker(s) started (executor: ${process.env.EXECUTOR || 'agent'})`);
  return async () => { timers.forEach(clearInterval); await Promise.all(stops.map((s) => s())); };
}

// Standalone entry: `npm run worker -w server` (the worker container in the production compose file).
if (import.meta.url === `file://${process.argv[1]}`) {
  const pool = createPool();
  await migrate(pool);
  const stop = startPlatform(pool);
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, async () => { await (await stop)(); await pool.end(); process.exit(0); });
}
