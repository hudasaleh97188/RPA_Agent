/** Time zone helpers for daily schedules. The zone comes from APP_TIMEZONE (an IANA name such as "Europe/London"), default UTC. */
export const appTimezone = () => process.env.APP_TIMEZONE || 'UTC';

function offsetMs(tz: string, at: Date): number {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
    .formatToParts(at).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(at.getTime() / 1000) * 1000;
}

/** The UTC instant at which the wall clock in `tz` reads y-m-d h:min. Handles daylight saving. */
export function zonedToUtc(y: number, m: number, d: number, h: number, min: number, tz: string): Date {
  const guess = Date.UTC(y, m - 1, d, h, min);
  const first = guess - offsetMs(tz, new Date(guess));
  return new Date(guess - offsetMs(tz, new Date(first)));
}

export function localDate(at: Date, tz: string): { y: number; m: number; d: number } {
  const [y, m, d] = at.toLocaleDateString('en-CA', { timeZone: tz }).split('-').map(Number);
  return { y, m, d };
}
export const dayKey = (at: Date, tz = appTimezone()) => at.toLocaleDateString('en-CA', { timeZone: tz });

const slot = (time: string, y: number, m: number, d: number, tz: string) => { const [h, min] = time.split(':').map(Number); return zonedToUtc(y, m, d, h, min, tz); };

/** The next daily "HH:MM" slot strictly after `now`. */
export function nextDaily(time: string, now: Date, tz = appTimezone()): Date {
  const { y, m, d } = localDate(now, tz);
  const today = slot(time, y, m, d, tz);
  if (today.getTime() > now.getTime()) return today;
  const t = new Date(Date.UTC(y, m - 1, d + 1));
  return slot(time, t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate(), tz);
}

/** The most recent daily "HH:MM" slot at or before `now`. */
export function lastDaily(time: string, now: Date, tz = appTimezone()): Date {
  const { y, m, d } = localDate(now, tz);
  const today = slot(time, y, m, d, tz);
  if (today.getTime() <= now.getTime()) return today;
  const t = new Date(Date.UTC(y, m - 1, d - 1));
  return slot(time, t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate(), tz);
}
