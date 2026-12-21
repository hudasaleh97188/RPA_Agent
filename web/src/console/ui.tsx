import type { ReactNode } from 'react';

export type Status = 'healthy' | 'degraded' | 'failing' | 'paused';
export const STATUS_LABEL: Record<Status, string> = { healthy: 'Healthy', degraded: 'Degraded', failing: 'Failing', paused: 'Paused' };
export const STATUS_COLOR: Record<Status, string> = { healthy: '#0B6B52', degraded: '#8A5300', failing: '#B42318', paused: '#5B6560' };

/** Status by shape as well as colour: circle, diamond, square, ring. */
export function StatusMark({ status, size = 14 }: { status: Status; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 14 14" role="img" aria-label={STATUS_LABEL[status]}>
      {status === 'healthy' && <circle cx="7" cy="7" r="6" fill="#0B6B52" />}
      {status === 'degraded' && <path d="M7 .5 13.5 7 7 13.5.5 7z" fill="#8A5300" />}
      {status === 'failing' && <rect x="1" y="1" width="12" height="12" fill="#B42318" />}
      {status === 'paused' && <circle cx="7" cy="7" r="5" fill="none" stroke="#5B6560" strokeWidth="2" />}
    </svg>
  );
}

export function Strip({ days }: { days: string[] }) {
  const f = (c: string) => (c === 'r' ? { y: 4, h: 22, c: '#0B6B52' } : c === 'd' ? { y: 12, h: 14, c: '#8A5300' } : c === 'f' ? { y: 20, h: 6, c: '#B42318' } : { y: 24, h: 2, c: '#AEB6AC' });
  const n = (k: string) => days.filter((d) => d === k).length;
  return (
    <svg width="150" height="28" viewBox="0 0 150 28" role="img" aria-label={`Last 30 days: ${n('r')} replayed, ${n('d')} drift, ${n('f')} failed`}>
      {days.map((d, i) => { const b = f(d); return <rect key={i} x={i * 5} y={b.y} width="3" height={b.h} fill={b.c} />; })}
    </svg>
  );
}

export function Loading({ error }: { error?: string }) {
  return error ? <div className="err" role="alert">{error}</div> : <p className="muted" role="status">Loading…</p>;
}

export function Rows({ items }: { items: [string, ReactNode][] }) {
  return <div className="rows">{items.map(([k, v]) => <div className="r" key={k}><span>{k}</span><span>{v}</span></div>)}</div>;
}
