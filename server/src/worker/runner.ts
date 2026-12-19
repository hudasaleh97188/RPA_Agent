import type pg from 'pg';
import { appendAudit, withTx } from '../audit.js';
import { sendAlert } from './alerts.js';
import { hashOf, type ExecResult, type Executor, type Spec } from './executor.js';

export interface WorkerOptions {
  id: string;
  /** Hard limit for one run. Plan default: 10 minutes. */
  timeoutMs?: number;
  maxAttempts?: number;
  /** A running job whose worker has not reported for this long is taken back. */
  staleAfterMs?: number;
  heartbeatMs?: number;
}
const DEFAULTS = { timeoutMs: Number(process.env.RUN_TIMEOUT_MS) || 600_000, maxAttempts: 3, staleAfterMs: 120_000, heartbeatMs: 20_000 };

/** Claims the oldest due job, keeping to one running job per target site. */
export async function claimJob(pool: pg.Pool, workerId: string) {
  return withTx(pool, async (c) => {
    await c.query('select pg_advisory_xact_lock(7002)');
    const { rows } = await c.query(
      `update run_jobs set status = 'running', locked_by = $1, started_at = now(), heartbeat_at = now(), attempts = attempts + 1
       where id = (select j.id from run_jobs j join rpas r on r.id = j.rpa_id
                   where j.status = 'queued' and j.run_after <= now()
                     and not exists (select 1 from run_jobs x join rpas rx on rx.id = x.rpa_id where x.status = 'running' and rx.site = r.site)
                   order by j.run_after, j.id for update of j skip locked limit 1) returning *`, [workerId]);
    return rows[0] ?? null;
  });
}

/** Puts back jobs whose worker went away (crash, container restart). */
export async function reapStale(pool: pg.Pool, staleAfterMs = DEFAULTS.staleAfterMs, maxAttempts = DEFAULTS.maxAttempts): Promise<number> {
  return withTx(pool, async (c) => {
    const { rows } = await c.query(`select j.id, j.attempts, j.rpa_id, r.name from run_jobs j join rpas r on r.id = j.rpa_id where j.status = 'running' and j.heartbeat_at < now() - ($1 || ' milliseconds')::interval for update of j skip locked`, [String(staleAfterMs)]);
    for (const j of rows) {
      const giveUp = j.attempts >= maxAttempts;
      await c.query(`update run_jobs set status = $2, locked_by = null, error = 'Worker stopped reporting', run_after = now() where id = $1`, [j.id, giveUp ? 'failed' : 'queued']);
      await appendAudit(c, { actor: 'scheduler', eventType: giveUp ? 'run.abandoned' : 'run.requeued', rpaId: j.rpa_id, subject: j.name, detail: 'Worker stopped reporting', payload: { jobId: j.id } });
    }
    return rows.length;
  });
}

/** Runs one claimed job and records everything: run, steps, checks, audit events, drift version, alerts. */
export async function processJob(pool: pg.Pool, job: any, executor: Executor, opts: WorkerOptions): Promise<'done' | 'failed' | 'retry'> {
  const o = { ...DEFAULTS, ...opts };
  const rpa = (await pool.query('select id, name, site, owner_id from rpas where id = $1', [job.rpa_id])).rows[0];
  const ver = (await pool.query('select id, n, spec, trace from rpa_versions where id = $1', [job.version_id])).rows[0];
  const actor = `worker ${o.id}`;
  await withTx(pool, (c) => appendAudit(c, { actor, eventType: 'run.started', rpaId: rpa.id, subject: `${rpa.name} · v${ver.n}`, detail: job.trigger === 'manual' ? 'Manual run' : 'Scheduled run', payload: { jobId: job.id } }));

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), o.timeoutMs);
  const beat = setInterval(() => { pool.query('update run_jobs set heartbeat_at = now() where id = $1', [job.id]).catch(() => {}); }, o.heartbeatMs);
  const started = new Date();
  let res: ExecResult;
  try {
    res = await executor.run({ rpa, version: { id: ver.id, n: ver.n, spec: ver.spec as Spec, trace: ver.trace }, signal: ctl.signal });
    if (ctl.signal.aborted && res.status === 'failed') res = { ...res, error: `Timed out after ${Math.round(o.timeoutMs / 1000)}s`, transient: true };
  } catch (err) {
    res = { path: 'llm', status: 'failed', drift: false, steps: [], checks: [], rows: 0, tokens: 0, costUsd: 0, outputHash: null, error: (err as Error).message, transient: true };
  } finally { clearTimeout(timer); clearInterval(beat); }
  const durationMs = Date.now() - started.getTime();

  // Network errors and timeouts retry with backoff. A changed site or a failed check does not: retrying cannot fix it.
  if (res.status === 'failed' && res.transient && job.attempts < Math.min(3, o.maxAttempts)) {
    const backoffS = 30 * 2 ** (job.attempts - 1);
    await withTx(pool, async (c) => {
      await c.query(`update run_jobs set status = 'queued', locked_by = null, run_after = now() + ($2 || ' seconds')::interval, error = $3 where id = $1`, [job.id, String(backoffS), res.error]);
      await appendAudit(c, { actor, eventType: 'run.retry', rpaId: rpa.id, subject: rpa.name, detail: `${res.error} · retry in ${backoffS}s`, payload: { jobId: job.id, attempt: job.attempts } });
    });
    return 'retry';
  }

  let alert: string | null = null;
  await withTx(pool, async (c) => {
    const run = (await c.query(
      `insert into runs (rpa_id, version_id, trigger, triggered_by, path, status, drift, started_at, duration_ms, tokens, cost_usd, rows, output_hash, worker, error, job_id)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) returning id`,
      [rpa.id, ver.id, job.trigger, job.triggered_by, res.path, res.status, res.drift, started, durationMs, res.tokens, res.costUsd, res.status === 'success' ? res.rows : 0, res.outputHash, o.id, res.error, job.id])).rows[0].id as number;
    for (const [i, s] of res.steps.entries()) await c.query('insert into run_steps values ($1,$2,$3,$4,$5,$6,$7)', [run, i + 1, s.how, s.call, s.result, s.status, s.durationMs]);
    for (const [i, k] of res.checks.entries()) await c.query('insert into run_checks values ($1,$2,$3,$4)', [run, i + 1, k.label, k.passed]);

    if (res.status === 'success') {
      await appendAudit(c, { actor, eventType: 'run.completed', rpaId: rpa.id, subject: `${rpa.name} · run ${run}`, detail: `${res.path === 'replay' ? 'Replay' : 'LLM'} · ${res.rows} rows · ${res.tokens} tokens`, payload: { runId: run, outputHash: res.outputHash } });
      if (res.newTrace && !ver.trace) {
        await c.query('update rpa_versions set trace = $2 where id = $1', [ver.id, JSON.stringify(res.newTrace)]);
        await appendAudit(c, { actor, eventType: 'trace.recorded', rpaId: rpa.id, subject: `v${ver.n}`, detail: 'First recorded trace saved as the replay baseline', payload: { runId: run } });
      } else if (res.drift) {
        await appendAudit(c, { actor, eventType: 'drift.detected', rpaId: rpa.id, subject: `${rpa.name} · run ${run}`, detail: 'The recorded steps failed and the LLM repaired the run', payload: { runId: run } });
        const open = (await c.query("select id from rpa_versions where rpa_id = $1 and kind = 'drift' and state = 'submitted'", [rpa.id])).rows[0];
        if (!open && res.newTrace) {
          const n = (await c.query('select coalesce(max(n),0) + 1 as n from rpa_versions where rpa_id = $1', [rpa.id])).rows[0].n;
          const vrow = (await c.query('select impact_class, impact from rpa_versions where id = $1', [ver.id])).rows[0];
          const hash = hashOf({ spec: ver.spec, trace: res.newTrace });
          const v = (await c.query(`insert into rpa_versions (rpa_id, n, kind, state, spec, spec_hash, impact_class, impact, built_by, submitted_at, trace) values ($1,$2,'drift','submitted',$3,$4,$5,$6,$7,now(),$8) returning id`,
            [rpa.id, n, JSON.stringify(ver.spec), hash, vrow.impact_class, JSON.stringify(vrow.impact), rpa.owner_id, JSON.stringify(res.newTrace)])).rows[0];
          await appendAudit(c, { actor, eventType: 'drift.submitted', rpaId: rpa.id, subject: `v${n}`, detail: 'New trace from the LLM repair awaits approval', payload: { versionId: v.id, runId: run } });
        }
        alert = `${rpa.name}: the site changed. The LLM repaired run ${run} and the data was delivered. The new trace needs approval.`;
      }
    } else {
      await appendAudit(c, { actor, eventType: 'run.failed', rpaId: rpa.id, subject: `${rpa.name} · run ${run}`, detail: res.error ?? 'Failed', payload: { runId: run } });
      alert = `${rpa.name}: run ${run} failed. ${res.error ?? ''}`.trim();
    }
    await c.query('update run_jobs set status = $2, run_id = $3, locked_by = null, error = $4 where id = $1', [job.id, res.status === 'success' ? 'done' : 'failed', run, res.error]);
    await c.query('update workers set jobs_done = jobs_done + 1, current_job = null where id = $1', [o.id]);
  });
  if (alert) {
    const sent = await sendAlert(alert);
    await withTx(pool, (c) => appendAudit(c, { actor: 'alerts', eventType: 'alert.raised', rpaId: rpa.id, subject: rpa.name, detail: `${alert} (webhook: ${sent})`, payload: { jobId: job.id } }));
  }
  return res.status === 'success' ? 'done' : 'failed';
}

/** Polling loop of one worker. Returns a stop function. */
export function startWorker(pool: pg.Pool, executor: Executor, opts: WorkerOptions & { pollMs?: number }) {
  let stopped = false;
  const pollMs = opts.pollMs ?? 3000;
  const loop = (async () => {
    await pool.query('insert into workers (id) values ($1) on conflict (id) do update set started_at = now(), heartbeat_at = now()', [opts.id]);
    while (!stopped) {
      await pool.query('update workers set heartbeat_at = now() where id = $1', [opts.id]).catch(() => {});
      const job = await claimJob(pool, opts.id).catch(() => null);
      if (!job) { await new Promise((r) => setTimeout(r, pollMs)); continue; }
      await pool.query('update workers set current_job = $2 where id = $1', [opts.id, job.id]);
      await processJob(pool, job, executor, opts).catch((e) => console.error(`worker ${opts.id}: job ${job.id}`, e));
    }
  })();
  return async () => { stopped = true; await loop; };
}
