import { useApi } from '../api';
import { num } from '../util';
import { Loading } from '../ui';

interface Data { database: { bytes: number; runs: number; audit_events: number; rpas: number }; chain: { ok: boolean; checked: number; verifiedAt: string } }

export function Platform() {
  const { data, error } = useApi<Data>('/platform');
  if (!data) return <Loading error={error} />;
  const d = data.database;
  const figs: [string, string][] = [[num(d.rpas), 'active RPAs'], [num(d.runs), 'runs recorded'], [num(d.audit_events), 'audit records'], [`${(d.bytes / 1048576).toFixed(1)} MB`, 'database size']];
  const later: [string, string][] = [['Queue depth and workers', 'Phase 2 (scheduler and worker containers)'], ['Backups and restore tests', 'Phase 4 (pg_dump, WAL archive, restore test)'], ['Artifacts disk', 'Phase 4 (screenshots and traces volume)']];
  return (
    <>
      <div className="c-head"><div><h1>Platform</h1><p className="lede">What the console can see today. Anything not connected yet is listed below, not faked.</p></div></div>
      <section className="kpis" style={{ borderTop: '2px solid var(--ink)', paddingTop: 16 }} aria-label="Database">{figs.map(([v, k]) => <div key={k}><b>{v}</b><span>{k}</span></div>)}</section>
      <section className={`ok-band${data.chain.ok ? '' : ' bad-band'}`}><b>{data.chain.ok ? 'Audit chain intact' : 'Audit chain BROKEN'}</b><span style={{ fontSize: 13 }}>{num(data.chain.checked)} records re-checked</span><a href="#/audit" style={{ fontWeight: 600 }}>Open the log →</a></section>
      <section><h2 style={{ marginBottom: 8 }}>Not connected yet</h2>
        <div className="rows">{later.map(([k, v]) => <div className="r" key={k}><span style={{ color: 'var(--ink)' }}>{k}</span><span style={{ fontWeight: 400, color: 'var(--muted)' }}>{v}</span></div>)}</div>
      </section>
    </>
  );
}
