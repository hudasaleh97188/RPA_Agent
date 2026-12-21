import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { verifyChain } from '../src/audit.js';
import { createPool, migrate } from '../src/db/index.js';
import { AgentExecutor, credentialsFor, countRows, type ExecResult, type Executor } from '../src/worker/executor.js';
import { claimJob, processJob, reapStale } from '../src/worker/runner.js';
import { enqueueManual, lastDue, schedulerTick } from '../src/worker/scheduler.js';
import type { AgentEvent, RunInput } from '../src/agent.js';

const pool = createPool(process.env.TEST_DATABASE_URL || 'postgres://rpa:rpa@localhost:5432/rpa_test');
let owner = 0;

before(async () => {
  await pool.query('drop schema if exists output cascade; drop schema public cascade; create schema public');
  await migrate(pool);
});
after(() => pool.end());
beforeEach(async () => {
  await pool.query('drop schema if exists output cascade; drop schema public cascade; create schema public'); await migrate(pool);   // audit_events cannot be truncated, so start from a clean schema
  owner = (await pool.query("insert into users (name,email,role) values ('Owner','o@x','builder') returning id")).rows[0].id;
});

const spec = { start_url: 'https://x.example', output_schema: { rows: [{ a: 1 }] }, check_defs: [{ path: 'rows', minCount: 1 }] };
async function mkRpa(name: string, site = 'site-a', time: string | null = '06:00', trace: unknown = null, createdAt = '2026-01-01') {
  const r = (await pool.query('insert into rpas (name,site,destination,schedule_label,schedule_time,owner_id,created_at) values ($1,$2,$3,$4,$5,$6,$7) returning id', [name, site, 'none', 'Daily', time, owner, createdAt])).rows[0].id;
  const v = (await pool.query("insert into rpa_versions (rpa_id,n,state,spec,spec_hash,built_by,trace) values ($1,3,'approved',$2,'h',$3,$4) returning id", [r, JSON.stringify(spec), owner, trace ? JSON.stringify(trace) : null])).rows[0].id;
  await pool.query('update rpas set active_version_id = $2 where id = $1', [r, v]);
  return { rpaId: r as number, versionId: v as number };
}
const exec = (over: Partial<ExecResult> = {}): Executor => ({ run: async () => ({ path: 'replay', status: 'success', drift: false, steps: [{ how: 'replay', call: 'navigate', result: 'ok', status: 'ok', durationMs: 1 }], checks: [{ label: 'Output matches the schema', passed: true }], rows: 5, tokens: 0, costUsd: 0, outputHash: 'abc', error: null, ...over }) });
const queue = async (rpaId: number, versionId: number) => (await pool.query("insert into run_jobs (rpa_id,version_id,trigger) values ($1,$2,'manual') returning *", [rpaId, versionId])).rows[0];
const claimed = async (rpaId: number, versionId: number) => { await queue(rpaId, versionId); return claimJob(pool, 'w1'); };
const W = { id: 'w1', heartbeatMs: 1e6 };
const chainOk = async () => assert.equal((await verifyChain(pool)).ok, true);

describe('scheduler', () => {
  const at = (iso: string) => new Date(iso);
  test('lastDue is the latest 06:00 slot', () => {
    assert.equal(lastDue('06:00', at('2026-12-20T06:10:00Z'), 'UTC').toISOString(), '2026-12-20T06:00:00.000Z');
    assert.equal(lastDue('06:00', at('2026-12-20T01:00:00Z'), 'UTC').toISOString(), '2026-12-19T06:00:00.000Z');
  });
  test('queues a due slot exactly once', async () => {
    await mkRpa('A');
    assert.deepEqual(await schedulerTick(pool, at('2026-12-20T06:10:00Z')), { queued: 1, missed: 0 });
    assert.deepEqual(await schedulerTick(pool, at('2026-12-20T06:11:00Z')), { queued: 0, missed: 0 });
    assert.equal((await pool.query('select count(*)::int n from run_jobs')).rows[0].n, 1);
  });
  test('records a missed run once when the slot is too old', async () => {
    await mkRpa('A');
    assert.deepEqual(await schedulerTick(pool, at('2026-12-20T07:30:00Z')), { queued: 0, missed: 1 });
    assert.deepEqual(await schedulerTick(pool, at('2026-12-20T07:31:00Z')), { queued: 0, missed: 0 });
    assert.equal((await pool.query("select count(*)::int n from audit_events where event_type = 'run.missed'")).rows[0].n, 1);
    await chainOk();
  });
  test('skips paused, manual-only and not-yet-created RPAs, and slots that already ran', async () => {
    const p = await mkRpa('Paused'); await pool.query("update rpas set paused_at = now(), paused_by = $2, paused_reason = 'x' where id = $1", [p.rpaId, owner]);
    await mkRpa('Manual', 'b', null);
    await mkRpa('New', 'c', '06:00', null, '2026-12-20T06:03:00Z');
    const done = await mkRpa('Done', 'd');
    await pool.query("insert into runs (rpa_id,version_id,trigger,path,status,started_at,duration_ms) values ($1,$2,'schedule','replay','success','2026-12-20T06:00:00Z',1000)", [done.rpaId, done.versionId]);
    assert.deepEqual(await schedulerTick(pool, at('2026-12-20T06:05:00Z')), { queued: 0, missed: 0 });
  });
  test('manual runs: one at a time, never while paused', async () => {
    const a = await mkRpa('A');
    assert.ok(await enqueueManual(pool, a.rpaId, owner, 'Owner'));
    assert.equal(await enqueueManual(pool, a.rpaId, owner, 'Owner'), null);
    const b = await mkRpa('B', 'site-b'); await pool.query("update rpas set paused_at = now(), paused_by = $2, paused_reason = 'x' where id = $1", [b.rpaId, owner]);
    await assert.rejects(enqueueManual(pool, b.rpaId, owner, 'Owner'), /paused/);
  });
});

describe('queue', () => {
  test('one running job per target site, other sites proceed', async () => {
    const a = await mkRpa('A', 'same'), b = await mkRpa('B', 'same'), c = await mkRpa('C', 'other');
    for (const x of [a, b, c]) await queue(x.rpaId, x.versionId);
    const j1 = await claimJob(pool, 'w1'), j2 = await claimJob(pool, 'w2'), j3 = await claimJob(pool, 'w3');
    assert.equal(j1.rpa_id, a.rpaId); assert.equal(j2.rpa_id, c.rpaId); assert.equal(j3, null);
  });
  test('two workers never claim the same job', async () => {
    const a = await mkRpa('A'); await queue(a.rpaId, a.versionId);
    const got = await Promise.all([claimJob(pool, 'w1'), claimJob(pool, 'w2')]);
    assert.equal(got.filter(Boolean).length, 1);
  });
  test('the reaper takes back a job whose worker went silent, and gives up after 3 attempts', async () => {
    const a = await mkRpa('A'); const j = await claimed(a.rpaId, a.versionId);
    await pool.query("update run_jobs set heartbeat_at = now() - interval '10 minutes' where id = $1", [j.id]);
    assert.equal(await reapStale(pool), 1);
    assert.equal((await pool.query('select status from run_jobs where id = $1', [j.id])).rows[0].status, 'queued');
    await pool.query("update run_jobs set status = 'running', attempts = 3, heartbeat_at = now() - interval '10 minutes' where id = $1", [j.id]);
    await reapStale(pool);
    assert.equal((await pool.query('select status from run_jobs where id = $1', [j.id])).rows[0].status, 'failed');
    await chainOk();
  });
});

describe('processing a job', () => {
  test('a replay success is recorded with steps, checks, audit events and a valid chain', async () => {
    const a = await mkRpa('A'); const j = await claimed(a.rpaId, a.versionId);
    assert.equal(await processJob(pool, j, exec(), W), 'done');
    const run = (await pool.query('select * from runs')).rows[0];
    assert.equal(run.status, 'success'); assert.equal(run.path, 'replay'); assert.equal(run.rows, 5); assert.equal(run.job_id, j.id);
    assert.equal((await pool.query('select count(*)::int n from run_steps')).rows[0].n, 1);
    assert.equal((await pool.query('select status from run_jobs where id = $1', [j.id])).rows[0].status, 'done');
    await chainOk();
  });
  test('drift: delivered, flagged, one drift version submitted for approval (and only one)', async () => {
    const trace = { key: 'k', backend: 'b', url: 'u', createdAt: 'x', steps: [], extract: { name: 'e', args: {} } };
    const a = await mkRpa('A', 'site-a', '06:00', trace);
    const drift = exec({ path: 'llm', drift: true, tokens: 19000, newTrace: { ...trace, key: 'k2' } });
    for (let i = 0; i < 2; i++) { const j = await claimed(a.rpaId, a.versionId); assert.equal(await processJob(pool, j, drift, W), 'done'); }
    const v = (await pool.query("select n, state, kind, trace from rpa_versions where kind = 'drift'")).rows;
    assert.equal(v.length, 1); assert.equal(v[0].state, 'submitted'); assert.equal(v[0].n, 4); assert.equal(v[0].trace.key, 'k2');
    assert.equal((await pool.query('select count(*)::int n from runs where drift')).rows[0].n, 2);
    assert.equal((await pool.query('select trace->>\'key\' k from rpa_versions where id = $1', [a.versionId])).rows[0].k, 'k');  // baseline untouched
    await chainOk();
  });
  test('a first recorded trace becomes the baseline with no drift version', async () => {
    const a = await mkRpa('A'); const j = await claimed(a.rpaId, a.versionId);
    await processJob(pool, j, exec({ path: 'llm', newTrace: { key: 'k', backend: 'b', url: 'u', createdAt: 'x', steps: [], extract: { name: 'e', args: {} } } }), W);
    assert.equal((await pool.query('select trace->>\'key\' k from rpa_versions where id = $1', [a.versionId])).rows[0].k, 'k');
    assert.equal((await pool.query("select count(*)::int n from rpa_versions where kind = 'drift'")).rows[0].n, 0);
  });
  test('a failed check fails the run, is not retried and raises an alert event', async () => {
    const a = await mkRpa('A'); const j = await claimed(a.rpaId, a.versionId);
    assert.equal(await processJob(pool, j, exec({ status: 'failed', rows: 0, error: 'Check failed: at least one row', checks: [{ label: 'rows', passed: false }] }), W), 'failed');
    assert.equal((await pool.query("select count(*)::int n from audit_events where event_type = 'alert.raised'")).rows[0].n, 1);
    assert.equal((await pool.query('select rows, status from runs')).rows[0].rows, 0);
  });
  test('network errors retry with backoff, then fail on the third attempt', async () => {
    const a = await mkRpa('A'); const bad = exec({ status: 'failed', error: 'fetch failed', transient: true });
    let j = await claimed(a.rpaId, a.versionId);
    assert.equal(await processJob(pool, j, bad, W), 'retry');
    assert.equal((await pool.query('select count(*)::int n from runs')).rows[0].n, 0);
    await pool.query("update run_jobs set run_after = now() where id = $1", [j.id]); j = await claimJob(pool, 'w1');
    assert.equal(j.attempts, 2); assert.equal(await processJob(pool, j, bad, W), 'retry');
    await pool.query("update run_jobs set run_after = now() where id = $1", [j.id]); j = await claimJob(pool, 'w1');
    assert.equal(await processJob(pool, j, bad, W), 'failed');
    assert.equal((await pool.query('select status from runs')).rows[0].status, 'failed');
  });
  test('the timeout aborts a hung run', async () => {
    const a = await mkRpa('A'); const j = await claimed(a.rpaId, a.versionId);
    const hang: Executor = { run: ({ signal }) => new Promise((resolve) => signal.addEventListener('abort', () => resolve({ path: 'llm', status: 'failed', drift: false, steps: [], checks: [], rows: 0, tokens: 0, costUsd: 0, outputHash: null, error: 'aborted' }))) };
    assert.equal(await processJob(pool, j, hang, { ...W, timeoutMs: 30 }), 'retry');
    assert.match((await pool.query('select error from run_jobs where id = $1', [j.id])).rows[0].error, /Timed out/);
  });
});

describe('AgentExecutor', () => {
  const trace = { key: 'KEY', backend: 'b', url: 'u', createdAt: 'x', steps: [], extract: { name: 'e', args: {} } };
  const ctx = (tr: any, sp: any = spec) => ({ rpa: { id: 1, name: 'A', site: 's' }, version: { id: 1, n: 3, spec: sp, trace: tr }, signal: new AbortController().signal });
  const fake = (o: { replayed: boolean; save?: boolean; fail?: string }) => async (input: RunInput, emit: (e: AgentEvent) => void) => {
    if (o.fail) throw new Error(o.fail);
    if (input.traces && !o.replayed) { assert.equal(await input.traces.load('KEY'), ctxTrace); await input.traces.delete('KEY'); if (o.save) await input.traces.save({ ...trace, key: 'NEW' }); }
    emit({ type: 'tool_call', step: 1, name: 'browser_click', args: { target: 'e1' } });
    emit({ type: 'tool_result', step: 1, name: 'browser_click', text: 'clicked', isError: false });
    const data = { rows: [{ a: 1 }, { a: 2 }] };
    emit({ type: 'result', data, model: 'm', steps: 1, usage: { backend: 'mcp-curated', replayed: o.replayed, llmCalls: 1, promptTokens: 10, completionTokens: 5, innerPromptTokens: 0, innerCompletionTokens: 0, totalTokens: 15 } });
    return data;
  };
  let ctxTrace: any = trace;
  test('replay: no drift, no new trace, zero LLM cost path', async () => {
    const r = await new AgentExecutor(fake({ replayed: true }) as any).run(ctx(trace));
    assert.equal(r.path, 'replay'); assert.equal(r.drift, false); assert.equal(r.newTrace, null); assert.equal(r.rows, 2); assert.equal(r.checks.every((c) => c.passed), true);
  });
  test('LLM repair with an approved baseline is drift, and the new trace is returned, not saved', async () => {
    ctxTrace = null;                                                   // key mismatch is simulated by load() returning the baseline only for KEY
    const r = await new AgentExecutor(fake({ replayed: false, save: true }) as any).run(ctx({ ...trace, key: 'OTHER' }));
    assert.equal(r.path, 'llm'); assert.equal(r.drift, true); assert.equal((r.newTrace as any).key, 'NEW');
  });
  test('first run (no baseline) is not drift', async () => {
    ctxTrace = null;
    const r = await new AgentExecutor(fake({ replayed: false, save: true }) as any).run(ctx(null));
    assert.equal(r.drift, false); assert.ok(r.newTrace);
  });
  test('errors: transient ones are marked retryable, and a spec without a schema cannot run', async () => {
    assert.equal((await new AgentExecutor(fake({ replayed: false, fail: 'fetch failed' }) as any).run(ctx(null))).transient, true);
    assert.equal((await new AgentExecutor(fake({ replayed: false, fail: 'Check failed' }) as any).run(ctx(null))).transient, false);
    assert.match((await new AgentExecutor().run(ctx(null, { start_url: 'x' }))).error!, /cannot run yet/);
  });
  test('credentials resolve by reference name and rows are counted', () => {
    assert.deepEqual(credentialsFor('licensing-svc', { RPA_CRED_LICENSING_SVC_USERNAME: 'u', RPA_CRED_LICENSING_SVC_PASSWORD: 'p' }), { username: 'u', password: 'p' });
    assert.equal(credentialsFor('nope', {}), undefined);
    assert.equal(countRows({ rows: [1, 2, 3] }), 3); assert.equal(countRows({ a: { b: [1] } }, 'a.b'), 1);
  });
});

describe('delivery', () => {
  const rows = (n: number) => ({ rows: Array.from({ length: n }, (_, i) => ({ i })) });
  const dest = (id: number, d: string) => pool.query('update rpas set destination = $2 where id = $1', [id, d]);

  test('table delivery writes rows with lineage, and re-delivering a run replaces rather than duplicates', async () => {
    const a = await mkRpa('A'); await dest(a.rpaId, 'table:things');
    const j = await claimed(a.rpaId, a.versionId);
    assert.equal(await processJob(pool, j, exec({ rows: 3, data: rows(3) }), W), 'done');
    const runId = (await pool.query('select id from runs')).rows[0].id;
    const got = (await pool.query('select run_id, row_n, source_url, data from output.things order by row_n')).rows;
    assert.equal(got.length, 3); assert.equal(got[0].run_id, runId); assert.equal(got[0].source_url, 'https://x.example'); assert.deepEqual(got[2].data, { i: 2 });
    const { deliver } = await import('../src/worker/destination.js');
    await deliver(pool, { kind: 'table', name: 'things' }, { runId, sourceUrl: 'u', extractedAt: new Date(), rows: [{ i: 9 }] });
    assert.equal((await pool.query('select count(*)::int n from output.things')).rows[0].n, 1);
    assert.equal((await pool.query('select count(*)::int n from output.things_latest')).rows[0].n, 1);
  });
  test('a row count that jumps is held, not delivered, and fails the run with an alert', async () => {
    const a = await mkRpa('A'); await dest(a.rpaId, 'table:things');
    await processJob(pool, await claimed(a.rpaId, a.versionId), exec({ rows: 100, data: rows(100) }), W);
    const j = await claimed(a.rpaId, a.versionId);
    assert.equal(await processJob(pool, j, exec({ rows: 10, data: rows(10) }), W), 'failed');
    const last = (await pool.query('select status, error from runs order by id desc limit 1')).rows[0];
    assert.equal(last.status, 'failed'); assert.match(last.error, /held, not delivered/);
    assert.equal((await pool.query('select count(*)::int n from output.things')).rows[0].n, 100);   // the good data is untouched
  });
  test('row_tolerance null turns the guard off', async () => {
    const a = await mkRpa('A'); await dest(a.rpaId, 'none');
    await pool.query("update rpa_versions set spec = spec || '{\"row_tolerance\": null}'::jsonb where id = $1", [a.versionId]);
    await processJob(pool, await claimed(a.rpaId, a.versionId), exec({ rows: 100, data: rows(100) }), W);
    assert.equal(await processJob(pool, await claimed(a.rpaId, a.versionId), exec({ rows: 1, data: rows(1) }), W), 'done');
  });
  test('file delivery writes the run file and latest.json', async () => {
    const os = await import('node:os'), fs = await import('node:fs/promises'), path = await import('node:path');
    process.env.OUTPUT_DIR = await fs.mkdtemp(path.join(os.tmpdir(), 'rpa-out-'));
    const a = await mkRpa('A'); await dest(a.rpaId, 'file:report');
    await processJob(pool, await claimed(a.rpaId, a.versionId), exec({ rows: 2, data: rows(2) }), W);
    const latest = JSON.parse(await fs.readFile(path.join(process.env.OUTPUT_DIR, 'report', 'latest.json'), 'utf8'));
    assert.equal(latest.rows.length, 2); assert.ok(latest.run_id);
    delete process.env.OUTPUT_DIR;
  });
  test('a bad destination fails the run instead of writing anywhere', async () => {
    const a = await mkRpa('A'); await dest(a.rpaId, 'table:Robert); drop table users;--');
    assert.equal(await processJob(pool, await claimed(a.rpaId, a.versionId), exec({ rows: 1, data: rows(1) }), W), 'failed');
    assert.match((await pool.query('select error from runs')).rows[0].error, /Bad destination/);
    assert.equal((await pool.query('select count(*)::int n from users')).rows[0].n, 1);
  });
});
