// Times are shown in the browser's own time zone.
const dayKey = (d: Date) => d.toLocaleDateString('en-CA');

/** "Today 05:30", "Yesterday 17:20" or "15 Dec 05:30", in your time zone. */
export function when(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso), now = new Date();
  const t = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  if (dayKey(d) === dayKey(now)) return `Today ${t}`;
  if (dayKey(d) === dayKey(new Date(now.getTime() - 864e5))) return `Yesterday ${t}`;
  if (dayKey(d) === dayKey(new Date(now.getTime() + 864e5))) return `Tomorrow ${t}`;
  return `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} ${t}`;
}

export function dur(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}

export const num = (n: number) => n.toLocaleString('en-US');
export const pct = (x: number | null) => (x === null ? '—' : `${Math.round(x * 100)}%`);
export function tokens(n: number): string { return n >= 10000 ? `${Math.round(n / 1000)}k` : num(n); }
export function repair(secs: number | null): string {
  if (secs === null) return '—';
  const h = Math.floor(secs / 3600), m = Math.round((secs % 3600) / 60);
  return h ? `${h}h ${m}m` : `${m}m`;
}
export const short = (h: string) => `${h.slice(0, 4)}…${h.slice(-3)}`;
export const route = (hash: string) => { location.hash = hash; };

/** "table:licences" -> `table “licences”`, "file:prices" -> `file “prices”`. */
export const destLabel = (d: string) => { const [k, ...n] = d.split(':'); return n.length ? `${k} “${n.join(':')}”` : d; };
