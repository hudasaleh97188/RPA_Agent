import { useApi } from '../api';
import { destLabel, num, pct, repair, tokens, when } from '../util';
import { Loading, Strip, STATUS_COLOR, STATUS_LABEL, StatusMark, type Status } from '../ui';
import { useState } from 'react';

interface Row { id: number; name: string; site: string; owner: string; destination: string; status: Status; reason: string; pausedBy: string | null;
  last: { id: number; startedAt: string; status: string; path: string; drift: boolean; rows: number; tokens: number } | null; nextRunAt: string | null; strip: string[] }
interface Data { drafts: { rpa_id: number; name: string; version_id: number; n: number; state: string; builder: string }[]; rpas: Row[]; attention: { kind: string; rpaId: number; versionId?: number; title: string; detail: string }[];
  kpis: { successRate7d: number | null; replayHitRate7d: number | null; tokens7d: number; meanRepairSecs: number | null } }

const COLS = 'minmax(120px,1fr) minmax(240px,2.4fr) minmax(160px,1.4fr) minmax(110px,1fr) 150px';

export function Overview() {
  const { data, error } = useApi<Data>('/overview');
  const [status, setStatus] = useState('all'), [owner, setOwner] = useState('all');
  if (!data) return <Loading error={error} />;
  const owners = [...new Set(data.rpas.map((r) => r.owner))];
  const rows = data.rpas.filter((r) => (status === 'all' || r.status === status) && (owner === 'all' || r.owner === owner));
  const how = (r: Row) => !r.last ? 'no runs yet' : r.last.status === 'failed' ? 'failed · LLM tried' : r.last.drift ? 'LLM repair · drift' : `replay · ${num(r.last.tokens)} tokens`;
  return (
    <>
      <div className="c-head">
        <div><h1>Overview</h1><p className="lede">{data.rpas.length} RPAs · updated {when(new Date().toISOString())}</p></div>
        <a className="btn primary" href="#/new">New RPA</a>
      </div>

      <section aria-label="Needs attention">
        <h2 className="eyebrow rule" style={{ paddingBottom: 6 }}>Needs a person · {data.attention.length}</h2>
        {data.attention.length === 0 && <p className="lede">Nothing needs a person right now.</p>}
        {data.attention.map((a, i) => (
          <div className="attn" key={i}>
            <div><b>{a.title}</b><span>{a.detail}</span></div>
            <a href={a.versionId ? `#/approvals/${a.versionId}` : `#/rpa/${a.rpaId}`} style={{ fontWeight: 600 }}>{a.versionId ? 'Review' : 'Open RPA'} →</a>
          </div>
        ))}
      </section>

      {data.drafts.length > 0 && (
        <section aria-label="Drafts"><h2 className="eyebrow rule" style={{ paddingBottom: 6 }}>Drafts · {data.drafts.length}</h2>
          {data.drafts.map((d) => <div className="attn" key={d.version_id}><div><b>{d.name} · v{d.n}</b><span>{d.state === 'dry_run_passed' ? 'Dry run passed, ready to submit' : 'Not proven yet'} · {d.builder}</span></div><a href={`#/draft/${d.version_id}`} style={{ fontWeight: 600 }}>Open →</a></div>)}
        </section>)}

      <section className="kpis" aria-label="Last 7 days">
        <div><b>{pct(data.kpis.successRate7d)}</b><span>runs succeeded in the last 7 days</span></div>
        <div><b>{pct(data.kpis.replayHitRate7d)}</b><span>replay hit rate: runs with zero LLM calls</span></div>
        <div><b>{tokens(data.kpis.tokens7d)}</b><span>LLM tokens in the last 7 days</span></div>
        <div><b>{repair(data.kpis.meanRepairSecs)}</b><span>mean time to repair after drift</span></div>
      </section>

      <section aria-label="All RPAs" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div className="c-head" style={{ alignItems: 'center' }}>
          <h2>All RPAs</h2>
          <div className="c-actions">
            <label className="f">Status<select value={status} onChange={(e) => setStatus(e.target.value)}><option value="all">All</option>{(Object.keys(STATUS_LABEL) as Status[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}</select></label>
            <label className="f">Owner<select value={owner} onChange={(e) => setOwner(e.target.value)}><option value="all">Anyone</option>{owners.map((o) => <option key={o}>{o}</option>)}</select></label>
          </div>
        </div>
        <div className="tbl"><div>
          <div className="tr h" style={{ gridTemplateColumns: COLS }}><span>Status</span><span>RPA</span><span>Last run</span><span>Next run</span><span>30 days</span></div>
          {rows.map((r) => (
            <a className="tr" href={`#/rpa/${r.id}`} key={r.id} style={{ gridTemplateColumns: COLS }}>
              <span className="st" style={{ color: STATUS_COLOR[r.status] }} title={r.reason}><StatusMark status={r.status} />{STATUS_LABEL[r.status]}</span>
              <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}><b style={{ fontSize: 16 }}>{r.name}</b><span className="muted" style={{ fontSize: 13 }}>{r.site} · {r.owner} · {destLabel(r.destination)}</span></span>
              <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}><span>{r.last ? `${when(r.last.startedAt)} · ${r.last.status === 'failed' ? 'failed' : `${num(r.last.rows)} rows`}` : '—'}</span><span className="mono muted" style={{ fontSize: 12 }}>{how(r)}</span></span>
              <span className="muted">{r.status === 'paused' ? `Paused${r.pausedBy ? ` by ${r.pausedBy}` : ''}` : when(r.nextRunAt)}</span>
              <Strip days={r.strip} />
            </a>
          ))}
          {rows.length === 0 && <p className="lede" style={{ padding: 12 }}>No RPA matches these filters.</p>}
        </div></div>
        <p className="muted" style={{ margin: 0, fontSize: 13, display: 'flex', flexWrap: 'wrap', gap: '6px 22px' }}>Bars: <span>tall green = replayed, no LLM</span><span>amber = needed the LLM</span><span>short red = failed</span></p>
      </section>
    </>
  );
}
