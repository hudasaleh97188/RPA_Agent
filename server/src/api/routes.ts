import express from 'express';
import type pg from 'pg';
import { verifyChain, type ChainReport } from '../audit.js';
import { computeHealth, dailyStrip, nextRun, type RunLite } from '../health.js';
import { lineDiff, specLines } from '../diff.js';
import { authenticate, devAuthAllowed, requireRole } from './auth.js';
import { enqueueManual } from '../worker/scheduler.js';
import { createDraft, editVersion, newVersion, requestDryRun } from './designer.js';
import { decideVersion, HttpError, setPaused, submitVersion } from './versions.js';

const lite = (r: any): RunLite => ({ status: r.status, drift: r.drift, startedAt: new Date(r.started_at), rows: r.rows });
const id = (v: string | string[]) => { const n = Number(Array.isArray(v) ? v[0] : v); if (!Number.isInteger(n)) throw new HttpError(400, 'Bad id'); return n; };

export function createApi(pool: pg.Pool): express.Router {
  const api = express.Router();
  let lastVerify: ChainReport | null = null;

  // Dev-only user list so the console can switch between roles. Never exposed once real sign-in exists.
  api.get('/users', async (_req, res) => {
    if (!devAuthAllowed()) return void res.status(404).end();
    res.json((await pool.query('select id, name, role from users order by id')).rows);
  });
  api.use(authenticate(pool));
  api.get('/me', (req, res) => res.json(req.user));

  api.get('/overview', async (_req, res) => {
    const now = new Date();
    const rpas = (await pool.query(`select r.*, u.name as owner, p.name as paused_by_name from rpas r join users u on u.id = r.owner_id left join users p on p.id = r.paused_by where r.retired_at is null and r.active_version_id is not null order by r.id`)).rows;
    const runs = (await pool.query(`select * from runs where started_at > now() - interval '31 days' and trigger <> 'dry_run' order by started_at desc`)).rows;
    const drafts = (await pool.query(`select r.id as rpa_id, r.name, v.id as version_id, v.n, v.state, u.name as builder from rpas r join rpa_versions v on v.rpa_id = r.id join users u on u.id = v.built_by where r.active_version_id is null and r.retired_at is null and v.state in ('draft','dry_run_passed') order by v.id desc`)).rows;
    const rows = rpas.map((r) => {
      const mine = runs.filter((x) => x.rpa_id === r.id);
      const l = mine.map(lite);
      const h = computeHealth({ paused: !!r.paused_at, scheduleHours: r.schedule_hours, runs: l, now });
      const nx = r.paused_at ? null : nextRun(r.schedule_time, now);
      return { id: r.id, name: r.name, site: r.site, owner: r.owner, destination: r.destination, status: h.status, reason: h.reason, pausedBy: r.paused_by_name,
        last: mine[0] ? { id: mine[0].id, startedAt: mine[0].started_at, status: mine[0].status, path: mine[0].path, drift: mine[0].drift, rows: mine[0].rows, tokens: mine[0].tokens } : null,
        nextRunAt: nx, strip: dailyStrip(l, now) };
    });
    const pending = (await pool.query(`select v.id, v.n, v.kind, v.submitted_at, r.id as rpa_id, r.name, u.name as builder, v.impact_class from rpa_versions v join rpas r on r.id = v.rpa_id join users u on u.id = v.built_by where v.state = 'submitted' order by v.submitted_at`)).rows;
    const attention = [
      ...rows.filter((r) => r.status === 'failing').map((r) => ({ kind: 'failing', rpaId: r.id, title: `${r.name}: ${r.reason}`, detail: r.last ? `Last run ${r.last.status}, ${r.last.rows} rows.` : '' })),
      ...pending.map((p) => ({ kind: p.kind === 'drift' ? 'drift' : 'approval', rpaId: p.rpa_id, versionId: p.id, title: p.kind === 'drift' ? `${p.name}: new trace waiting for approval` : `${p.name} v${p.n} waits for a second person`, detail: `Submitted by ${p.builder} · impact class: ${p.impact_class}` })),
    ];
    const week = runs.filter((x) => now.getTime() - new Date(x.started_at).getTime() <= 7 * 864e5);
    const ok = week.filter((x) => x.status === 'success');
    const drifts = (await pool.query(`select extract(epoch from (v.decided_at - r.started_at)) as secs from rpa_versions v join runs r on r.rpa_id = v.rpa_id and r.drift where v.kind = 'drift' and v.state = 'approved'`)).rows;
    res.json({
      generatedAt: now, rpas: rows, attention, drafts,
      kpis: { successRate7d: week.length ? ok.length / week.length : null, replayHitRate7d: week.length ? week.filter((x) => x.path === 'replay' && x.status === 'success').length / week.length : null, tokens7d: week.reduce((s, x) => s + x.tokens, 0), meanRepairSecs: drifts.length ? drifts.reduce((s, x) => s + x.secs, 0) / drifts.length : null },
    });
  });

  api.get('/rpas/:id', async (req, res) => {
    const rid = id(req.params.id), now = new Date();
    const r = (await pool.query('select r.*, u.name as owner, u.id as owner_user_id, p.name as paused_by_name from rpas r join users u on u.id = r.owner_id left join users p on p.id = r.paused_by where r.id = $1', [rid])).rows[0];
    if (!r) throw new HttpError(404, 'RPA not found');
    const runs = (await pool.query('select * from runs where rpa_id = $1 order by started_at desc limit 40', [rid])).rows;
    const versions = (await pool.query('select v.id, v.n, v.kind, v.state, v.spec_hash, v.submitted_at, v.decided_at, v.decision_reason, b.name as built_by, d.name as decided_by from rpa_versions v join users b on b.id = v.built_by left join users d on d.id = v.decided_by where v.rpa_id = $1 order by v.n desc', [rid])).rows;
    const health = computeHealth({ paused: !!r.paused_at, scheduleHours: r.schedule_hours, runs: runs.filter((x) => x.trigger !== 'dry_run').map(lite), now });
    const tokens = (await pool.query(`select d::date as day, coalesce(sum(tokens),0)::int as tokens from generate_series(now()::date - 29, now()::date, '1 day') d left join runs on runs.rpa_id = $1 and runs.started_at::date = d::date group by d order by d`, [rid])).rows;
    // An open drift: a submitted drift version, compared with the active trace.
    const drift = versions.find((v) => v.kind === 'drift' && v.state === 'submitted');
    let driftDiff = null;
    if (drift) {
      const [nw, old] = await Promise.all([pool.query('select spec from rpa_versions where id = $1', [drift.id]), pool.query('select spec from rpa_versions where id = $1', [r.active_version_id])]);
      driftDiff = { versionId: drift.id, lines: lineDiff(specLines(old.rows[0]?.spec ?? {}), specLines(nw.rows[0].spec)) };
    }
    res.json({ rpa: { id: r.id, ownerId: r.owner_user_id, name: r.name, site: r.site, owner: r.owner, destination: r.destination, schedule: r.schedule_label, activeVersionId: r.active_version_id, paused: !!r.paused_at, pausedBy: r.paused_by_name, pausedReason: r.paused_reason }, health, versions, runs: runs.slice(0, 10), tokens, drift: driftDiff });
  });

  api.get('/runs/:id', async (req, res) => {
    const rid = id(req.params.id);
    const run = (await pool.query('select r.*, p.name as rpa_name, p.destination, v.n as version_n, u.name as triggered_by_name from runs r join rpas p on p.id = r.rpa_id join rpa_versions v on v.id = r.version_id left join users u on u.id = r.triggered_by where r.id = $1', [rid])).rows[0];
    if (!run) throw new HttpError(404, 'Run not found');
    const [steps, checks, audit] = await Promise.all([
      pool.query('select * from run_steps where run_id = $1 order by n', [rid]),
      pool.query('select * from run_checks where run_id = $1 order by n', [rid]),
      pool.query(`select seq, ts, event_type, detail from audit_events where payload->>'runId' = $1 order by seq`, [String(rid)]),
    ]);
    res.json({ run, steps: steps.rows, checks: checks.rows, audit: audit.rows });
  });

  api.get('/approvals', async (_req, res) => {
    const rows = (await pool.query(`select v.id, v.n, v.kind, v.impact_class, v.submitted_at, r.id as rpa_id, r.name, u.name as builder from rpa_versions v join rpas r on r.id = v.rpa_id join users u on u.id = v.built_by where v.state = 'submitted' order by v.submitted_at`)).rows;
    res.json(rows);
  });

  api.get('/versions/:id', async (req, res) => {
    const vid = id(req.params.id);
    const v = (await pool.query('select v.*, r.name as rpa_name, r.destination, b.name as built_by_name from rpa_versions v join rpas r on r.id = v.rpa_id join users b on b.id = v.built_by where v.id = $1', [vid])).rows[0];
    if (!v) throw new HttpError(404, 'Version not found');
    const base = (await pool.query("select spec from rpa_versions where rpa_id = $1 and state in ('approved','retired') and n < $2 order by n desc limit 1", [v.rpa_id, v.n])).rows[0];
    const job = (await pool.query('select id, trigger, status, error, run_id, created_at from run_jobs where version_id = $1 order by id desc limit 1', [vid])).rows[0] ?? null;
    const dry = (await pool.query("select id, status, error, rows, duration_ms, started_at from runs where version_id = $1 and trigger = 'dry_run' order by id desc limit 1", [vid])).rows[0] ?? null;
    const checks = dry ? (await pool.query('select label, passed from run_checks where run_id = $1 order by n', [dry.id])).rows : [];
    res.json({ job, dryRun: dry, dryChecks: checks, version: v, diff: base ? lineDiff(specLines(base.spec), specLines(v.spec)) : specLines(v.spec).map((text) => ({ sign: '+' as const, text })), canDecide: req.user!.id !== v.built_by && ['approver', 'admin'].includes(req.user!.role) });
  });
  api.post('/rpas', requireRole('builder', 'admin'), async (req, res) => res.status(201).json(await createDraft(pool, req.user!, req.body ?? {})));
  api.post('/rpas/:id/versions', requireRole('builder', 'admin'), async (req, res) => res.status(201).json(await newVersion(pool, req.user!, id(req.params.id))));
  api.put('/versions/:id/spec', requireRole('builder', 'admin'), async (req, res) => res.json(await editVersion(pool, req.user!, id(req.params.id), req.body ?? {})));
  api.post('/versions/:id/dry-run', requireRole('builder', 'admin'), async (req, res) => res.status(202).json(await requestDryRun(pool, req.user!, id(req.params.id))));
  api.post('/versions/:id/submit', requireRole('builder', 'admin'), async (req, res) => res.json(await submitVersion(pool, id(req.params.id), req.user!)));
  api.post('/versions/:id/approve', requireRole('approver', 'admin'), async (req, res) => res.json(await decideVersion(pool, id(req.params.id), req.user!, 'approve', req.body?.reason)));
  api.post('/versions/:id/reject', requireRole('approver', 'admin'), async (req, res) => res.json(await decideVersion(pool, id(req.params.id), req.user!, 'reject', req.body?.reason)));
  api.post('/rpas/:id/pause', requireRole('operator', 'approver', 'admin'), async (req, res) => res.json(await setPaused(pool, id(req.params.id), req.user!, true, req.body?.reason)));
  api.post('/rpas/:id/resume', requireRole('operator', 'approver', 'admin'), async (req, res) => res.json(await setPaused(pool, id(req.params.id), req.user!, false, '')));

  api.post('/rpas/:id/run', requireRole('operator', 'approver', 'admin'), async (req, res) => {
    try {
      const job = await enqueueManual(pool, id(req.params.id), req.user!.id, req.user!.name);
      if (!job) throw new HttpError(409, 'A run for this RPA is already queued or running');
      res.status(202).json(job);
    } catch (e) { throw e instanceof HttpError ? e : new HttpError(409, (e as Error).message); }
  });

  api.get('/audit', async (req, res) => {
    const days = Math.min(Number(req.query.days) || 7, 3650), rpa = req.query.rpa ? id(String(req.query.rpa)) : null;
    const type = req.query.type ? String(req.query.type) : null;
    const rows = (await pool.query(
      `select seq, ts, actor, event_type, rpa_id, subject, detail, prev_hash, hash from audit_events where ts > now() - ($1 || ' days')::interval and ($2::int is null or rpa_id = $2) and ($3::text is null or event_type like $3 || '%') order by ts desc, seq desc limit 200`,
      [String(days), rpa, type])).rows;
    res.json({ events: rows, verify: lastVerify });
  });
  api.get('/audit/verify', async (_req, res) => { lastVerify = await verifyChain(pool); res.json(lastVerify); });

  api.get('/platform', async (_req, res) => {
    const [size, counts, chain, q, workers, day] = await Promise.all([
      pool.query('select pg_database_size(current_database())::bigint as bytes'),
      pool.query(`select (select count(*) from runs) as runs, (select count(*) from audit_events) as audit_events, (select count(*) from rpas where retired_at is null) as rpas`),
      lastVerify ? Promise.resolve(lastVerify) : verifyChain(pool),
      pool.query(`select count(*) filter (where status = 'queued')::int as queued, count(*) filter (where status = 'running')::int as running,
                  extract(epoch from now() - min(run_after) filter (where status = 'queued'))::int as oldest_secs,
                  count(*) filter (where status = 'missed' and created_at > now() - interval '24 hours')::int as missed_24h from run_jobs`),
      pool.query(`select id, current_job, jobs_done, extract(epoch from now() - heartbeat_at)::int as age_secs from workers order by id`),
      pool.query(`select count(*)::int as runs, count(*) filter (where status = 'failed')::int as failed from runs where started_at > now() - interval '24 hours'`),
    ]);
    lastVerify = chain;
    // Backups and disk are not connected yet (phase 4): say so instead of showing made-up numbers.
    res.json({
      database: { bytes: size.rows[0].bytes, ...counts.rows[0] }, chain,
      queue: q.rows[0], last24h: day.rows[0],
      workers: workers.rows.map((w) => ({ id: w.id, currentJob: w.current_job, jobsDone: w.jobs_done, ageSecs: w.age_secs, alive: w.age_secs < 60 })),
      backups: null, artifactsDisk: null,
    });
  });

  api.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err instanceof HttpError) return void res.status(err.status).json({ error: err.message });
    console.error(err);
    res.status(500).json({ error: 'Internal error' });
  });
  return api;
}
