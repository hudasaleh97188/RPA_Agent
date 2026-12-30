import { appTimezone, dayKey, nextDaily } from './tz.js';

export type Status = 'healthy' | 'degraded' | 'failing' | 'paused';
export interface RunLite { status: 'success' | 'failed'; drift: boolean; startedAt: Date; rows: number }
export interface HealthInput { paused: boolean; scheduleHours: number; runs: RunLite[]; now: Date }

/** One health status per RPA, computed from its recent runs (newest first). Rules from the production plan. */
export function computeHealth({ paused, scheduleHours, runs, now }: HealthInput): { status: Status; reason: string } {
  if (paused) return { status: 'paused', reason: 'Paused by a person' };
  if (!runs.length) return { status: 'degraded', reason: 'No runs yet' };
  const [a, b] = runs;
  if (a.status === 'failed' && b?.status === 'failed') return { status: 'failing', reason: '2 consecutive failures' };
  const lastOk = runs.find((r) => r.status === 'success');
  const ageH = lastOk ? (now.getTime() - lastOk.startedAt.getTime()) / 3.6e6 : Infinity;
  if (ageH > scheduleHours * 1.5) return { status: 'failing', reason: 'Data is older than 1.5× the schedule interval' };
  if (a.status === 'failed') return { status: 'degraded', reason: 'Last run failed' };
  if (a.drift) return { status: 'degraded', reason: 'Last run needed the LLM (drift)' };
  const prevOk = runs.slice(1).find((r) => r.status === 'success');
  if (prevOk && prevOk.rows > 0 && Math.abs(a.rows - prevOk.rows) / prevOk.rows > 0.1) return { status: 'degraded', reason: 'Row count moved more than 10%' };
  const week = runs.filter((r) => now.getTime() - r.startedAt.getTime() <= 7 * 864e5);
  if (week.length && week.filter((r) => r.status === 'success').length / week.length < 0.9) return { status: 'degraded', reason: '7-day success rate is under 90%' };
  return { status: 'healthy', reason: 'Last run succeeded by replay' };
}

/** One letter per day for the last `days` days: r replayed, d drift, f failed, x no run. */
export function dailyStrip(runs: RunLite[], now: Date, days = 30): string[] {
  const out: string[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const day = dayKey(new Date(now.getTime() - i * 864e5));
    const r = runs.find((x) => dayKey(x.startedAt) === day);
    out.push(!r ? 'x' : r.status === 'failed' ? 'f' : r.drift ? 'd' : 'r');
  }
  return out;
}

/** Next scheduled run for a daily "HH:MM" schedule in the app time zone. */
export function nextRun(time: string | null, now: Date, tz = appTimezone()): Date | null {
  return time ? nextDaily(time, now, tz) : null;
}
