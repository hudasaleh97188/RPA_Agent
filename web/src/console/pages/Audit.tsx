import { useState } from 'react';
import { useApi } from '../api';
import { num, short } from '../util';
import { Loading } from '../ui';

interface Ev { seq: number; ts: string; actor: string; event_type: string; rpa_id: number | null; subject: string; detail: string; prev_hash: string; hash: string }
interface Chain { ok: boolean; checked: number; head: string; brokenAtSeq?: number; reason?: string; verifiedAt: string }
const TYPES: [string, string][] = [['', 'All events'], ['version.', 'Versions and approvals'], ['drift.', 'Drift'], ['run.', 'Runs'], ['rpa.', 'Pause and resume']];
const COLS = '130px 1.7fr 1fr 1.2fr 160px';

export function Audit() {
  const [rpa, setRpa] = useState(''), [type, setType] = useState(''), [days, setDays] = useState('30');
  const rpas = useApi<{ rpas: { id: number; name: string }[] }>('/overview').data?.rpas;
  const { data, error } = useApi<{ events: Ev[] }>(`/audit?days=${days}${rpa ? `&rpa=${rpa}` : ''}${type ? `&type=${type}` : ''}`);
  const chain = useApi<Chain>('/audit/verify').data;
  const exportJson = () => {
    const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), chain, filters: { rpa, type, days }, events: data?.events }, null, 2)], { type: 'application/json' });
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: 'audit-export.json' }); a.click(); URL.revokeObjectURL(a.href);
  };
  return (
    <>
      <div className="c-head">
        <div><h1>Audit log</h1><p className="lede">Append-only. Each record carries the hash of the one before it.</p></div>
        <button className="btn primary" onClick={exportJson} disabled={!data}>Export these events (JSON)</button>
      </div>
      {chain && (
        <section className={`ok-band${chain.ok ? '' : ' bad-band'}`} aria-label="Chain verification">
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <b style={{ fontSize: 17 }}>{chain.ok ? 'Chain intact' : `Chain broken at record ${chain.brokenAtSeq}`}</b>
            <span style={{ fontSize: 13 }}>{chain.ok ? 'Re-computed just now from the first record' : chain.reason}</span>
          </div>
          <div><span className="mono" style={{ fontSize: 18 }}>{num(chain.checked)}</span><br /><span style={{ fontSize: 13 }}>records checked</span></div>
          <div style={{ minWidth: 0 }}><span className="mono" style={{ fontSize: 14, wordBreak: 'break-all' }}>head {chain.head.slice(0, 8)}…{chain.head.slice(-4)}</span></div>
        </section>
      )}
      <div className="c-actions">
        <label className="f">RPA<select value={rpa} onChange={(e) => setRpa(e.target.value)}><option value="">All RPAs</option>{rpas?.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
        <label className="f">Event type<select value={type} onChange={(e) => setType(e.target.value)}>{TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <label className="f">Period<select value={days} onChange={(e) => setDays(e.target.value)}><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="365">Last year</option></select></label>
      </div>
      {!data ? <Loading error={error} /> : (
        <div className="tbl"><div style={{ minWidth: 900 }}>
          <div className="tr h" style={{ gridTemplateColumns: COLS }}><span>When</span><span>Event</span><span>Who</span><span>Subject</span><span>Hash chain</span></div>
          {data.events.map((e) => (
            <div className="tr" key={e.seq} style={{ gridTemplateColumns: COLS, alignItems: 'start', fontSize: 14, lineHeight: 1.4 }}>
              <span className="mono muted" style={{ fontSize: 12 }}>{new Date(e.ts).toLocaleString('en-GB', { timeZone: 'Asia/Dubai', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
              <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}><b>{e.event_type}</b><span className="muted" style={{ fontSize: 13 }}>{e.detail}</span></span>
              <span>{e.actor}</span><span style={{ color: '#3D4742' }}>{e.subject}</span>
              <span className="mono muted" style={{ fontSize: 12, lineHeight: 1.6 }}>{short(e.prev_hash)}<br />→ <span style={{ color: 'var(--ink)', fontWeight: 500 }}>{short(e.hash)}</span></span>
            </div>
          ))}
          {data.events.length === 0 && <p className="lede" style={{ padding: 12 }}>No events match.</p>}
        </div></div>
      )}
      <p className="muted" style={{ margin: 0, fontSize: 13, maxWidth: 760, lineHeight: 1.5 }}>Retention (proposed, to be confirmed against ADAFSA’s records policy): events 3 years, screenshots and traces 12 months, LLM prompt text 90 days.</p>
    </>
  );
}
