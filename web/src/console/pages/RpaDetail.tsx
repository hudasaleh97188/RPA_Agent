import { useState } from 'react';
import { api, useApi, type Me } from '../api';
import { destLabel, dur, num, short, when } from '../util';
import { Loading, STATUS_COLOR, STATUS_LABEL, StatusMark, type Status } from '../ui';

interface Data {
  rpa: { id: number; name: string; ownerId: number; site: string; owner: string; destination: string; schedule: string; activeVersionId: number; paused: boolean; pausedBy: string | null; pausedReason: string | null };
  health: { status: Status; reason: string };
  versions: { id: number; n: number; kind: string; state: string; spec_hash: string; decided_at: string | null; built_by: string; decided_by: string | null; submitted_at: string | null }[];
  runs: { id: number; started_at: string; trigger: string; path: string; drift: boolean; status: string; tokens: number; rows: number; duration_ms: number }[];
  tokens: { day: string; tokens: number }[];
  drift: { versionId: number; lines: { sign: string; text: string }[] } | null;
}

const VERSION_NOTE = (v: Data['versions'][number]) =>
  v.state === 'submitted' ? `${v.kind === 'drift' ? 'Trace from drift' : 'Submitted'} · waiting for an Approver`
  : v.state === 'approved' ? `Active · approved by ${v.decided_by}, ${when(v.decided_at)}`
  : v.state === 'rejected' ? `Rejected by ${v.decided_by}`
  : v.state === 'retired' ? 'Retired' : `${v.state.replace(/_/g, ' ')} · built by ${v.built_by}`;

const COLS = '70px 1.3fr 1fr 1fr 90px 90px 80px';

export function RpaDetail({ id, me }: { id: number; me: Me }) {
  const { data, error, reload } = useApi<Data>(`/rpas/${id}`);
  const [pausing, setPausing] = useState(false), [reason, setReason] = useState(''), [msg, setMsg] = useState('');
  if (!data) return <Loading error={error} />;
  const { rpa, health, runs, versions, drift } = data;
  const canEdit = ['builder', 'admin'].includes(me.role) && (me.role === 'admin' || me.id === rpa.ownerId);
  const canPause = ['operator', 'approver', 'admin'].includes(me.role);
  const act = async (path: string, body?: unknown) => { setMsg(''); try { await api(path, { method: 'POST', body }); setPausing(false); setReason(''); reload(); } catch (e) { setMsg((e as Error).message); throw e; } };
  const max = Math.max(1, ...data.tokens.map((t) => t.tokens));
  return (
    <>
      <div className="c-head">
        <div>
          <a href="#/" style={{ fontSize: 14, textDecoration: 'none' }}>← Overview</a>
          <h1><StatusMark status={health.status} size={20} />{rpa.name}</h1>
          <p className="lede" style={{ maxWidth: 'none' }}>
            <b style={{ color: STATUS_COLOR[health.status] }}>{STATUS_LABEL[health.status]}</b>: {health.reason}. {rpa.site} · owner {rpa.owner} · into <span className="mono">{destLabel(rpa.destination)}</span> · {rpa.schedule}
          </p>
        </div>
        {canEdit && <button className="btn" onClick={() => api<{ versionId: number }>(`/rpas/${id}/versions`, { method: 'POST' }).then((r) => { location.hash = `#/draft/${r.versionId}`; }, (e: Error) => setMsg(e.message))}>New version</button>}
        {canPause && (
          <div className="c-actions">
            {!rpa.paused && <button className="btn" onClick={() => act(`/rpas/${id}/run`).then(() => setMsg('Run queued. It appears below when a worker picks it up.'), () => {})}>Run now</button>}
            {rpa.paused ? <button className="btn" onClick={() => act(`/rpas/${id}/resume`)}>Resume</button> : <button className="btn" onClick={() => setPausing(!pausing)}>Pause</button>}
          </div>
        )}
      </div>
      {rpa.paused && <div className="note">Paused by {rpa.pausedBy}: {rpa.pausedReason}</div>}
      {pausing && (
        <form className="c-actions" onSubmit={(e) => { e.preventDefault(); act(`/rpas/${id}/pause`, { reason }); }}>
          <label className="f" style={{ flex: '1 1 320px' }}>Reason (kept in the audit log)<input type="text" value={reason} onChange={(e) => setReason(e.target.value)} /></label>
          <button className="btn primary" style={{ alignSelf: 'flex-end' }} disabled={!reason.trim()}>Pause RPA</button>
        </form>
      )}
      {msg && <div className={msg.startsWith('Run queued') ? 'note' : 'err'} role="alert">{msg}</div>}

      {drift && (
        <section aria-label="Open drift" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <h2 className="rule">Drift: the site changed</h2>
          <p className="lede">The replay could not find a step, the LLM repaired it and the data was delivered. Until an Approver signs off the new trace, every run uses the LLM.</p>
          <div className="code">{drift.lines.map((l, i) => <div key={i} className={l.sign === '+' ? 'diff-add' : l.sign === '-' ? 'diff-del' : ''}>{l.sign} {l.text}</div>)}</div>
          <a href={`#/approvals/${drift.versionId}`} style={{ fontWeight: 600 }}>Open the approval →</a>
        </section>
      )}

      <section aria-label="Recent runs" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <h2>Recent runs</h2>
        <div className="tbl"><div>
          <div className="tr h" style={{ gridTemplateColumns: COLS }}><span>Run</span><span>Started</span><span>Trigger</span><span>Path</span><span>Tokens</span><span>Rows</span><span>Time</span></div>
          {runs.map((r) => (
            <a className="tr" key={r.id} href={`#/run/${r.id}`} style={{ gridTemplateColumns: COLS }}>
              <span className="mono" style={{ fontSize: 13 }}>#{r.id}</span><span>{when(r.started_at)}</span><span className="muted">{r.trigger}</span>
              <b style={{ color: r.status === 'failed' ? '#B42318' : r.drift ? '#8A5300' : '#0B6B52' }}>{r.status === 'failed' ? 'Failed' : r.drift ? 'LLM · drift' : 'Replay'}</b>
              <span className="mono" style={{ fontSize: 13 }}>{num(r.tokens)}</span><span className="mono" style={{ fontSize: 13 }}>{num(r.rows)}</span><span className="mono" style={{ fontSize: 13 }}>{dur(r.duration_ms)}</span>
            </a>
          ))}
        </div></div>
      </section>

      <div className="cols">
        <section aria-label="LLM tokens per day" style={{ flex: '1.4 1 420px', display: 'flex', flexDirection: 'column', gap: 10 }}>
          <h2>LLM tokens per day</h2>
          <p className="lede">Flat at zero while replay works. Each bar above zero is a run that needed the LLM.</p>
          <svg viewBox="0 0 440 150" width="100%" style={{ maxWidth: 520 }} role="img" aria-label={`LLM tokens per day over 30 days, highest ${num(max)}`}>
            <line x1="30" y1="120" x2="440" y2="120" stroke="#17211D" /><line x1="30" y1="20" x2="440" y2="20" stroke="#D2D7CF" />
            <text x="0" y="24" fontSize="11" fill="#55605A" fontFamily="IBM Plex Mono">{max >= 1000 ? `${Math.round(max / 1000)}k` : max}</text><text x="14" y="124" fontSize="11" fill="#55605A" fontFamily="IBM Plex Mono">0</text>
            {data.tokens.map((t, i) => { const h = Math.max(1.5, (t.tokens / max) * 100); return <rect key={t.day} x={32 + i * 13.6} y={120 - h} width="9" height={h} fill="#8A5300" />; })}
          </svg>
        </section>
        <section aria-label="Versions" style={{ flex: '1 1 320px', minWidth: 0 }}>
          <h2 style={{ marginBottom: 6 }}>Versions</h2>
          {versions.map((v) => (
            <div key={v.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '10px 0', borderTop: '1px solid var(--line)' }}>
              <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <b style={{ fontSize: 15 }}>{v.state === 'submitted' ? <a href={`#/approvals/${v.id}`}>v{v.n}</a> : `v${v.n}`}{v.id === rpa.activeVersionId ? ' · active' : ''}</b>
                <span className="muted" style={{ fontSize: 13 }}>{VERSION_NOTE(v)}</span>
              </span>
              <span className="mono muted" style={{ fontSize: 12 }}>{short(v.spec_hash)}</span>
            </div>
          ))}
        </section>
      </div>
    </>
  );
}
