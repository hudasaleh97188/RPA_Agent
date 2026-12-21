import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { appendAudit, verifyChain, withTx } from '../src/audit.js';
import { createPool, migrate } from '../src/db/index.js';
import { lineDiff } from '../src/diff.js';
import { computeHealth, dailyStrip, nextRun, type RunLite } from '../src/health.js';
import { seed } from '../src/seed.js';
import { decideVersion, setPaused, submitVersion } from '../src/api/versions.js';
import type { User } from '../src/api/auth.js';

const pool = createPool(process.env.TEST_DATABASE_URL || 'postgres://rpa:rpa@localhost:5432/rpa_test');
const U = async (name: string): Promise<User> => (await pool.query('select id, name, email, role from users where name = $1', [name])).rows[0];

before(async () => {
  await pool.query('drop schema if exists output cascade; drop schema public cascade; create schema public');
  await migrate(pool);
  await seed(pool);
});
after(() => pool.end());

describe('audit log', () => {
  test('a fresh chain verifies', async () => {
    const r = await verifyChain(pool);
    assert.equal(r.ok, true);
    assert.ok(r.checked > 20);
  });

  test('UPDATE, DELETE and TRUNCATE are rejected', async () => {
    await assert.rejects(pool.query("update audit_events set detail = 'x' where seq = 1"), /append-only/);
    await assert.rejects(pool.query('delete from audit_events where seq = 1'), /append-only/);
    await assert.rejects(pool.query('truncate audit_events'), /append-only/);
  });

  test('editing a record behind the trigger breaks the chain at that record', async () => {
    const c = await pool.connect();
    try {
      await c.query('alter table audit_events disable trigger audit_no_change');
      await c.query("update audit_events set detail = 'tampered' where seq = 5");
      const r = await verifyChain(pool);
      assert.equal(r.ok, false);
      assert.equal(r.brokenAtSeq, 5);
    } finally {
      await c.query('alter table audit_events enable trigger audit_no_change');
      c.release();
    }
  });

  test('concurrent appends keep one linear chain', async () => {
    // restore seq 5 by rebuilding from a clean schema, then hammer the log
    await pool.query('drop schema if exists output cascade; drop schema public cascade; create schema public');
    await migrate(pool); await seed(pool);
    await Promise.all(Array.from({ length: 20 }, (_, i) => withTx(pool, (c) => appendAudit(c, { actor: 't', eventType: 'test', subject: `e${i}` }))));
    const r = await verifyChain(pool);
    assert.equal(r.ok, true);
  });
});

describe('approvals', () => {
  test('the Builder cannot approve their own version', async () => {
    const omar = await U('Omar S.');
    const ver = (await pool.query("select v.id from rpa_versions v join rpas r on r.id = v.rpa_id where r.name = 'Retail price survey' and v.state = 'submitted'")).rows[0];
    await assert.rejects(decideVersion(pool, ver.id, { ...omar, role: 'approver' }, 'approve', 'looks fine'), /second person/);
  });

  test('a reason is required', async () => {
    const layla = await U('Layla H.');
    const ver = (await pool.query("select id from rpa_versions where state = 'submitted' limit 1")).rows[0];
    await assert.rejects(decideVersion(pool, ver.id, layla, 'approve', '  '), /reason/i);
  });

  test('approving makes it the active version, retires the old one and writes an audit event', async () => {
    const layla = await U('Layla H.');
    const ver = (await pool.query("select v.id, v.rpa_id from rpa_versions v join rpas r on r.id = v.rpa_id where r.name = 'Retail price survey' and v.state = 'submitted'")).rows[0];
    const before = (await pool.query('select count(*)::int as n from audit_events')).rows[0].n;
    await decideVersion(pool, ver.id, layla, 'approve', 'Checked spec, sample, impact and destination');
    const rpa = (await pool.query('select active_version_id from rpas where id = $1', [ver.rpa_id])).rows[0];
    assert.equal(rpa.active_version_id, ver.id);
    const states = (await pool.query('select n, state from rpa_versions where rpa_id = $1 order by n', [ver.rpa_id])).rows;
    assert.deepEqual(states.map((s) => s.state), ['retired', 'approved']);
    const after = (await pool.query('select count(*)::int as n from audit_events')).rows[0].n;
    assert.equal(after, before + 1);
    assert.equal((await verifyChain(pool)).ok, true);
  });

  test('a decided version cannot be decided again', async () => {
    const layla = await U('Layla H.');
    const ver = (await pool.query("select id from rpa_versions where state = 'approved' and n = 4 limit 1")).rows[0];
    await assert.rejects(decideVersion(pool, ver.id, layla, 'reject', 'changed my mind'), /submitted/);
  });

  test('only the Builder can submit, and only after a passed dry run', async () => {
    const omar = await U('Omar S.'), mariam = await U('Mariam K.');
    const rpa = (await pool.query("select id from rpas where name = 'Retail price survey'")).rows[0];
    const draft = (await pool.query("insert into rpa_versions (rpa_id,n,state,spec,spec_hash,built_by) values ($1,5,'draft','{}','h',$2) returning id", [rpa.id, omar.id])).rows[0];
    await assert.rejects(submitVersion(pool, draft.id, omar), /passed dry run/);
    await pool.query("update rpa_versions set state = 'dry_run_passed' where id = $1", [draft.id]);
    await assert.rejects(submitVersion(pool, draft.id, mariam), /Only its Builder/);
    assert.deepEqual(await submitVersion(pool, draft.id, omar), { state: 'submitted' });
  });

  test('pausing needs a reason and is audited', async () => {
    const sara = await U('Sara A.');
    const rpa = (await pool.query("select id from rpas where name = 'Licence register export'")).rows[0];
    await assert.rejects(setPaused(pool, rpa.id, sara, true, ''), /reason/i);
    await setPaused(pool, rpa.id, sara, true, 'Maintenance');
    const e = (await pool.query("select event_type from audit_events where rpa_id = $1 order by seq desc limit 1", [rpa.id])).rows[0];
    assert.equal(e.event_type, 'rpa.paused');
  });
});

describe('health rules', () => {
  const now = new Date('2026-12-16T12:00:00Z');
  const run = (hoursAgo: number, over: Partial<RunLite> = {}): RunLite => ({ status: 'success', drift: false, startedAt: new Date(now.getTime() - hoursAgo * 3.6e6), rows: 100, ...over });
  const h = (runs: RunLite[], paused = false) => computeHealth({ paused, scheduleHours: 24, runs, now }).status;

  test('healthy, degraded, failing, paused', () => {
    assert.equal(h([run(6), run(30), run(54)]), 'healthy');
    assert.equal(h([run(6, { drift: true }), run(30)]), 'degraded');
    assert.equal(h([run(6, { rows: 150 }), run(30)]), 'degraded');
    assert.equal(h([run(6, { status: 'failed' }), run(30, { status: 'failed' })]), 'failing');
    assert.equal(h([run(40), run(64)]), 'failing');
    assert.equal(h([run(6)], true), 'paused');
  });
  test('a single failure after a success is degraded, not failing', () => {
    assert.equal(h([run(6, { status: 'failed' }), run(30)]), 'degraded');
  });
  test('the daily strip marks gaps, drift and failures', () => {
    const s = dailyStrip([run(2, { drift: true }), run(26, { status: 'failed' })], now, 4);
    assert.deepEqual(s, ['x', 'x', 'f', 'd']);
  });
  test('next run is tomorrow once today has passed, in the given time zone', () => {
    assert.equal(nextRun('06:00', now, 'UTC')!.toISOString(), '2026-12-17T06:00:00.000Z');
    assert.equal(nextRun('23:00', now, 'UTC')!.toISOString(), '2026-12-16T23:00:00.000Z');
    assert.equal(nextRun('06:00', now, 'Asia/Kolkata')!.toISOString(), '2026-12-17T00:30:00.000Z');
    assert.equal(nextRun(null, now), null);
  });
  test('daylight saving: 06:00 in Berlin is 05:00 UTC in winter and 04:00 UTC in summer', () => {
    assert.equal(nextRun('06:00', new Date('2026-01-10T12:00:00Z'), 'Europe/Berlin')!.toISOString(), '2026-01-11T05:00:00.000Z');
    assert.equal(nextRun('06:00', new Date('2026-07-10T12:00:00Z'), 'Europe/Berlin')!.toISOString(), '2026-07-11T04:00:00.000Z');
    assert.equal(nextRun('02:30', new Date('2026-03-28T12:00:00Z'), 'Europe/Berlin')!.toISOString().slice(0, 10), '2026-03-29');
  });
});

test('line diff marks added and removed lines', () => {
  assert.deepEqual(lineDiff(['a', 'b', 'c'], ['a', 'x', 'c']).map((l) => l.sign + l.text), [' a', '-b', '+x', ' c']);
});
