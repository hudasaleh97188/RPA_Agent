import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { verifyChain } from '../src/audit.js';
import { createDraft, editVersion, newVersion, requestDryRun, type DraftInput } from '../src/api/designer.js';
import { decideVersion, submitVersion } from '../src/api/versions.js';
import type { User } from '../src/api/auth.js';
import { createPool, migrate } from '../src/db/index.js';
import type { ExecResult, Executor } from '../src/worker/executor.js';
import { claimJob, processJob } from '../src/worker/runner.js';
import { schedulerTick } from '../src/worker/scheduler.js';

const pool = createPool(process.env.TEST_DATABASE_URL || 'postgres://rpa:rpa@localhost:5432/rpa_test');
let ann: User, ben: User, cy: User;

beforeEach(async () => {
  await pool.query('drop schema if exists output cascade; drop schema public cascade; create schema public'); await migrate(pool);
  const mk = async (name: string, role: string) => (await pool.query('insert into users (name,email,role) values ($1,$2,$3) returning id, name, email, role', [name, `${name}@x`, role])).rows[0] as User;
  ann = await mk('Ann', 'builder'); ben = await mk('Ben', 'builder'); cy = await mk('Cy', 'approver');
});
after(() => pool.end());

const input = (over: Partial<DraftInput> = {}): DraftInput => ({ name: 'Prices', startUrl: 'https://shop.example/prices', outputSchema: '{"rows":[{"item":"x","price":1}]}', instructions: 'Open the staples page\nRead every price', checks: [{ path: 'rows', minCount: 1 }], scheduleTime: '07:00', destination: 'table:prices', ...over });
const trace = { key: 'k', backend: 'b', url: 'u', createdAt: 'x', steps: [], extract: { name: 'e', args: {} } };
const ok = (over: Partial<ExecResult> = {}): Executor => ({ run: async () => ({ path: 'llm', status: 'success', drift: false, steps: [{ how: 'llm', call: 'navigate', result: 'ok', status: 'ok', durationMs: 1 }], checks: [{ label: 'Output matches the schema', passed: true }], rows: 7, tokens: 9000, costUsd: 0.01, outputHash: 'h', data: { rows: Array.from({ length: 7 }, (_, i) => ({ item: `i${i}`, price: i })) }, error: null, newTrace: trace, ...over }) });
const dryRun = async (versionId: number, ex: Executor) => { await requestDryRun(pool, ann, versionId); const j = await claimJob(pool, 'w1'); return processJob(pool, j, ex, { id: 'w1', heartbeatMs: 1e6 }); };

describe('creating a draft', () => {
  test('creates the RPA and version 1 as a draft, owned by the Builder, with a derived site and a content hash', async () => {
    const { rpaId, versionId } = await createDraft(pool, ann, input());
    const r = (await pool.query('select site, owner_id, active_version_id, schedule_time from rpas where id = $1', [rpaId])).rows[0];
    assert.equal(r.site, 'shop.example'); assert.equal(r.owner_id, ann.id); assert.equal(r.active_version_id, null); assert.equal(r.schedule_time, '07:00');
    const v = (await pool.query('select state, spec, spec_hash from rpa_versions where id = $1', [versionId])).rows[0];
    assert.equal(v.state, 'draft'); assert.equal(v.spec.check_defs[0].minCount, 1); assert.deepEqual(v.spec.steps, ['Open the staples page', 'Read every price']); assert.equal(v.spec_hash.length, 64);
  });
  test('rejects input that could never run', async () => {
    await assert.rejects(createDraft(pool, ann, input({ startUrl: 'javascript:alert(1)' })), /http/);
    await assert.rejects(createDraft(pool, ann, input({ outputSchema: '{not json' })), /JSON/);
    await assert.rejects(createDraft(pool, ann, input({ destination: 'table:Bad Name' })), /Bad destination/);
    await assert.rejects(createDraft(pool, ann, input({ scheduleTime: '25:00' })), /Schedule time/);
    await assert.rejects(createDraft(pool, ann, input({ name: ' ' })), /name/);
    await assert.rejects(createDraft(pool, ann, input({ checks: [{ path: 'rows' } as any] })), /check/);
  });
  test('a draft does not appear as a live RPA and is never scheduled', async () => {
    await createDraft(pool, ann, input());
    assert.deepEqual(await schedulerTick(pool, new Date('2030-01-01T12:00:00Z')), { queued: 0, missed: 0 });
  });
});

describe('dry run, submit, approve', () => {
  test('the whole lifecycle: draft, dry run, submit, a second person approves, then it is scheduled', async () => {
    const { rpaId, versionId } = await createDraft(pool, ann, input());
    assert.equal(await dryRun(versionId, ok()), 'done');
    let v = (await pool.query('select state, sample, trace from rpa_versions where id = $1', [versionId])).rows[0];
    assert.equal(v.state, 'dry_run_passed'); assert.equal(v.sample.rows.length, 5); assert.deepEqual(v.sample.columns, ['item', 'price']); assert.equal(v.sample.totalRows, 7); assert.equal(v.trace.key, 'k');
    assert.equal((await pool.query("select count(*)::int n from runs where trigger = 'dry_run'")).rows[0].n, 1);
    assert.deepEqual(await submitVersion(pool, versionId, ann), { state: 'submitted' });
    await assert.rejects(decideVersion(pool, versionId, { ...ann, role: 'approver' }, 'approve', 'mine'), /second person/);
    await decideVersion(pool, versionId, cy, 'approve', 'Looks right');
    assert.equal((await pool.query('select active_version_id from rpas where id = $1', [rpaId])).rows[0].active_version_id, versionId);
    // 07:00 UTC slot is due and has no run: now it is scheduled
    const after = await schedulerTick(pool, new Date(Date.now() + 36e5 * 24));
    assert.equal(after.queued + after.missed, 1);
    assert.equal((await verifyChain(pool)).ok, true);
  });
  test('a dry run delivers nothing and stays out of the RPA health', async () => {
    const { versionId } = await createDraft(pool, ann, input());
    await dryRun(versionId, ok());
    assert.equal((await pool.query("select count(*)::int n from information_schema.tables where table_schema = 'output'")).rows[0].n, 0);
  });
  test('a failed dry run leaves the version a draft, and a failed check does too', async () => {
    const { versionId } = await createDraft(pool, ann, input());
    assert.equal(await dryRun(versionId, ok({ status: 'failed', error: 'Nothing found', rows: 0, data: undefined, newTrace: null })), 'failed');
    assert.equal((await pool.query('select state from rpa_versions where id = $1', [versionId])).rows[0].state, 'draft');
    await dryRun(versionId, ok({ checks: [{ label: 'rows', passed: false }] }));
    assert.equal((await pool.query('select state from rpa_versions where id = $1', [versionId])).rows[0].state, 'draft');
    await assert.rejects(submitVersion(pool, versionId, ann), /passed dry run/);
  });
  test('editing clears the dry run, and only the Builder may edit or run', async () => {
    const { versionId } = await createDraft(pool, ann, input());
    await dryRun(versionId, ok());
    await assert.rejects(editVersion(pool, ben, versionId, { instructions: 'x' }), /Only its Builder/);
    await assert.rejects(requestDryRun(pool, ben, versionId), /Only its Builder/);
    await editVersion(pool, ann, versionId, { instructions: 'Open the page\nRead prices\nSort them' });
    const v = (await pool.query('select state, trace, sample from rpa_versions where id = $1', [versionId])).rows[0];
    assert.equal(v.state, 'draft'); assert.equal(v.trace, null); assert.deepEqual(v.sample, []);
  });
  test('one run at a time per RPA, and a submitted version cannot be edited', async () => {
    const { versionId } = await createDraft(pool, ann, input());
    await requestDryRun(pool, ann, versionId);
    await assert.rejects(requestDryRun(pool, ann, versionId), /already queued/);
    await pool.query("update rpa_versions set state = 'submitted' where id = $1", [versionId]);
    await assert.rejects(editVersion(pool, ann, versionId, { instructions: 'x' }), /cannot be edited/);
  });
});

describe('changing a live RPA', () => {
  test('a new version copies the active spec, only one may be open, and approval swaps the active version', async () => {
    const { rpaId, versionId } = await createDraft(pool, ann, input());
    await dryRun(versionId, ok()); await submitVersion(pool, versionId, ann); await decideVersion(pool, versionId, cy, 'approve', 'ok');
    await assert.rejects(newVersion(pool, ben, rpaId), /Only the owner/);
    const v2 = await newVersion(pool, ann, rpaId);
    assert.equal(v2.n, 2);
    await assert.rejects(newVersion(pool, ann, rpaId), /still open/);
    await editVersion(pool, ann, v2.versionId, { instructions: 'Open the page\nRead prices\nSort them' });
    await dryRun(v2.versionId, ok()); await submitVersion(pool, v2.versionId, ann); await decideVersion(pool, v2.versionId, cy, 'approve', 'ok');
    const states = (await pool.query('select n, state from rpa_versions where rpa_id = $1 order by n', [rpaId])).rows.map((r) => r.state);
    assert.deepEqual(states, ['retired', 'approved']);
    assert.equal((await pool.query('select active_version_id from rpas where id = $1', [rpaId])).rows[0].active_version_id, v2.versionId);
  });
});
