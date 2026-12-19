import { useEffect } from 'react';
import { useApi } from '../api';
import { num } from '../util';
import { Loading } from '../ui';

interface Data {
  database: { bytes: number; runs: number; audit_events: number; rpas: number };
  chain: { ok: boolean; checked: number; verifiedAt: string };
  queue: { queued: number; running: number; oldest_secs: number | null; missed_24h: number };
  last24h: { runs: number; failed: number };
  workers: { id: string; currentJob: number | null; jobsDone: number; ageSecs: number; alive: boolean }[];
}

const ago = (s: number | null) => (s === null ? 'none waiting' : s < 90 ? `${s}s` : `${Math.round(s / 60)} min`);

export function Platform() {
  const { data, error, reload } = useApi<Data>('/platform');
  useEffect(() => { const t = setInterval(reload, 10_000); return () => clearInterval(t); }, [reload]);
  if (!data) return <Loading error={error} />;
  const d = data.database, q = data.queue, alive = data.workers.filter((w) => w.alive).length;
  const figs: [string, string, string?][] = [
    [num(q.queued), 'jobs waiting in the queue', `oldest: ${ago(q.oldest_secs)}`],
    [`${q.running} / ${alive}`, 'workers busy now', alive ? undefined : 'no worker is running'],
    [num(data.last24h.runs), 'runs in the last 24 hours', `${data.last24h.failed} failed`],
    [num(q.missed_24h), 'missed runs in the last 24 hours'],
  ];
  const later: [string, string][] = [['Backups and restore tests', 'Phase 4 (pg_dump, WAL archive, restore test)'], ['Artifacts disk', 'Phase 4 (screenshots and traces volume)']];
  return (
    <>
      <div className="c-head"><div><h1>Platform</h1><p className="lede">What the console can see today. Anything not connected yet is listed at the bottom, not faked.</p></div></div>
      {alive === 0 && <div className="note"><b>No worker is reporting.</b> Scheduled runs will queue but not start. Start one with <span className="mono">npm run worker -w server</span>.</div>}
      <section className="kpis" style={{ borderTop: '2px solid var(--ink)', paddingTop: 16 }} aria-label="Queue">
        {figs.map(([v, k, s]) => <div key={k}><b>{v}</b><span>{k}</span>{s && <span style={{ display: 'block', fontWeight: 600, fontSize: 12 }}>{s}</span>}</div>)}
      </section>
      <section><h2 style={{ marginBottom: 8 }}>Workers</h2>
        {data.workers.length === 0 && <p className="lede">No worker has ever reported.</p>}
        {data.workers.map((w) => (
          <div key={w.id} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 140px', gap: 14, alignItems: 'center', padding: '12px 0', borderTop: '1px solid var(--line)' }}>
            <span className="st mono" style={{ fontSize: 14 }}><svg width="12" height="12" viewBox="0 0 14 14" aria-hidden="true">{w.alive ? <circle cx="7" cy="7" r="6" fill="#0B6B52" /> : <rect x="1" y="1" width="12" height="12" fill="#B42318" />}</svg>{w.id}</span>
            <span style={{ fontSize: 14 }}>{!w.alive ? `Silent for ${ago(w.ageSecs)}` : w.currentJob ? `Running job ${w.currentJob}` : 'Idle'}</span>
            <span className="muted" style={{ fontSize: 13 }}>{num(w.jobsDone)} {w.jobsDone === 1 ? "job" : "jobs"} done</span>
          </div>
        ))}
      </section>
      <section className="kpis" aria-label="Database">
        <div><b>{num(d.rpas)}</b><span>active RPAs</span></div><div><b>{num(d.runs)}</b><span>runs recorded</span></div><div><b>{num(d.audit_events)}</b><span>audit records</span></div><div><b>{(d.bytes / 1048576).toFixed(1)} MB</b><span>database size</span></div>
      </section>
      <section className={`ok-band${data.chain.ok ? '' : ' bad-band'}`}><b>{data.chain.ok ? 'Audit chain intact' : 'Audit chain BROKEN'}</b><span style={{ fontSize: 13 }}>{num(data.chain.checked)} records re-checked</span><a href="#/audit" style={{ fontWeight: 600 }}>Open the log →</a></section>
      <section><h2 style={{ marginBottom: 8 }}>Not connected yet</h2>
        <div className="rows">{later.map(([k, v]) => <div className="r" key={k}><span style={{ color: 'var(--ink)' }}>{k}</span><span style={{ fontWeight: 400, color: 'var(--muted)' }}>{v}</span></div>)}</div>
      </section>
    </>
  );
}
