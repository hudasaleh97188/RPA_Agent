import type pg from 'pg';
import { appendAudit, withTx } from '../audit.js';
import { nextRun } from '../health.js';

/** A run that has not started this long after its scheduled time is reported as missed. */
export const MISSED_AFTER_MS = Number(process.env.MISSED_AFTER_MIN || 30) * 60_000;

/** The most recent scheduled instant at or before `now` for a daily "HH:MM" Asia/Dubai schedule. */
export function lastDue(time: string, now: Date): Date {
  return new Date(nextRun(time, now)!.getTime() - 864e5);
}

/**
 * One scheduler pass. Safe to run from several processes and to repeat: each (RPA, slot) is one row.
 * - queues a job when a slot is due and has no run yet
 * - records a missed run when the slot is too old to start
 */
export async function schedulerTick(pool: pg.Pool, now = new Date()): Promise<{ queued: number; missed: number }> {
  const rpas = (await pool.query(`select id, name, schedule_time, active_version_id, created_at from rpas where retired_at is null and paused_at is null and schedule_time is not null and active_version_id is not null`)).rows;
  let queued = 0, missed = 0;
  for (const r of rpas) {
    const due = lastDue(r.schedule_time, now);
    if (due < new Date(r.created_at)) continue;                       // the RPA did not exist yet
    const age = now.getTime() - due.getTime();
    const outcome = await withTx(pool, async (c) => {
      const have = await c.query(`select 1 from run_jobs where rpa_id = $1 and scheduled_for = $2 union all select 1 from runs where rpa_id = $1 and trigger = 'schedule' and started_at >= $2 - interval '1 minute' and started_at < $2 + interval '23 hours'`, [r.id, due]);
      if (have.rowCount) return 'none';
      if (age > MISSED_AFTER_MS) {
        await c.query(`insert into run_jobs (rpa_id, version_id, trigger, scheduled_for, status, error) values ($1,$2,'schedule',$3,'missed','Not started within the allowed window') on conflict do nothing`, [r.id, r.active_version_id, due]);
        await appendAudit(c, { actor: 'scheduler', eventType: 'run.missed', rpaId: r.id, subject: r.name, detail: `Scheduled ${due.toISOString()} but no run started`, payload: { scheduledFor: due.toISOString() } });
        return 'missed';
      }
      const ins = await c.query(`insert into run_jobs (rpa_id, version_id, trigger, scheduled_for) values ($1,$2,'schedule',$3) on conflict do nothing returning id`, [r.id, r.active_version_id, due]);
      return ins.rowCount ? 'queued' : 'none';                         // none: another job for this RPA is still active, so try again next tick
    });
    if (outcome === 'queued') queued++; else if (outcome === 'missed') missed++;
  }
  return { queued, missed };
}

/** Queues a manual run. Returns null when a run for this RPA is already queued or running. */
export async function enqueueManual(pool: pg.Pool, rpaId: number, userId: number, actor: string): Promise<{ jobId: number } | null> {
  return withTx(pool, async (c) => {
    const r = (await c.query('select id, name, active_version_id, paused_at, retired_at from rpas where id = $1 for update', [rpaId])).rows[0];
    if (!r || r.retired_at) throw new Error('RPA not found');
    if (r.paused_at) throw new Error('This RPA is paused. Resume it first.');
    if (!r.active_version_id) throw new Error('This RPA has no approved version yet.');
    const ins = await c.query(`insert into run_jobs (rpa_id, version_id, trigger, triggered_by) values ($1,$2,'manual',$3) on conflict do nothing returning id`, [rpaId, r.active_version_id, userId]);
    if (!ins.rowCount) return null;
    await appendAudit(c, { actor, eventType: 'run.queued', rpaId, subject: r.name, detail: 'Manual run', payload: { jobId: ins.rows[0].id } });
    return { jobId: ins.rows[0].id };
  });
}
