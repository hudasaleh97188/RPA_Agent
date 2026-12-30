import { useState } from 'react';
import { api, useApi } from '../api';
import { destLabel, when } from '../util';
import { Loading, Rows } from '../ui';

interface Item { id: number; n: number; kind: string; impact_class: string; submitted_at: string; rpa_id: number; name: string; builder: string }

export function Approvals() {
  const { data, error } = useApi<Item[]>('/approvals');
  if (!data) return <Loading error={error} />;
  return (
    <>
      <div className="c-head"><div><h1>Approvals</h1><p className="lede">Nothing reaches a schedule without a passed dry run and a second person’s approval.</p></div></div>
      {data.length === 0 && <p className="lede">No versions are waiting.</p>}
      <div className="tbl"><div>
        {data.map((a) => (
          <a key={a.id} className="tr" href={`#/approvals/${a.id}`} style={{ gridTemplateColumns: '2fr 1fr 1fr 1fr' }}>
            <b>{a.name} · v{a.n}</b><span>{a.kind === 'drift' ? 'New trace after drift' : 'New version'}</span><span className="muted">{a.builder} · {when(a.submitted_at)}</span><span>Impact: {a.impact_class}</span>
          </a>
        ))}
      </div></div>
    </>
  );
}

interface Ver {
  version: { id: number; rpa_id: number; n: number; kind: string; state: string; spec_hash: string; impact_class: string; impact: { affects?: string; personalData?: string }; sample: string[][] | { columns: string[]; rows: string[][]; totalRows: number }; rpa_name: string; destination: string; built_by_name: string; submitted_at: string };
  diff: { sign: string; text: string }[];
  canDecide: boolean;
}

const PARTS = ['Spec changes', 'Sample output', 'Impact class and notes', 'Destination and write mode'];

export function ApprovalReview({ id }: { id: number }) {
  const { data, error, reload } = useApi<Ver>(`/versions/${id}`);
  const [done, setDone] = useState([false, false, false, false]);
  const [reason, setReason] = useState('');
  const [msg, setMsg] = useState('');
  if (!data) return <Loading error={error} />;
  const { version: v, diff, canDecide } = data;
  const all = done.every(Boolean), open = v.state === 'submitted';
  const decide = async (what: 'approve' | 'reject') => {
    setMsg('');
    try { await api(`/versions/${id}/${what}`, { method: 'POST', body: { reason } }); location.hash = '#/approvals'; } catch (e) { setMsg((e as Error).message); reload(); }
  };
  return (
    <>
      <div className="c-head"><div>
        <a href="#/approvals" style={{ fontSize: 14, textDecoration: 'none' }}>← Approvals</a>
        <h1>{v.rpa_name}, version {v.n}</h1>
        <p className="lede">{v.kind === 'drift' ? 'New trace recorded when the LLM repaired a run.' : 'New version.'} Built by {v.built_by_name}, submitted {when(v.submitted_at)}. Content hash <span className="mono">{v.spec_hash.slice(0, 8)}…{v.spec_hash.slice(-3)}</span>{!open && ` · already ${v.state}`}</p>
      </div></div>
      <div className="cols" style={{ gap: 40 }}>
        <div style={{ flex: '1.7 1 520px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 34 }}>
          <section aria-label="Spec changes" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <h2 className="rule">1 · What changed in the spec</h2>
            <div className="code">{diff.map((l, i) => <div key={i} className={l.sign === '+' ? 'diff-add' : l.sign === '-' ? 'diff-del' : ''}>{l.sign} {l.text}</div>)}</div>
          </section>
          <section aria-label="Sample output" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <h2 className="rule">2 · Sample of the dry-run output</h2>
            {(() => {
              const cols = Array.isArray(v.sample) ? null : v.sample.columns, rows = Array.isArray(v.sample) ? v.sample : v.sample.rows;
              if (!rows.length) return <p className="lede">This version has no stored sample. A drift trace reuses the data the repaired run delivered; check that run.</p>;
              const g = `repeat(${rows[0].length}, minmax(0,1fr))`;
              return <div className="tbl"><div style={{ minWidth: 0 }}>{cols && <div className="tr h" style={{ gridTemplateColumns: g }}>{cols.map((c) => <span key={c}>{c}</span>)}</div>}{rows.map((r, i) => <div className="tr" key={i} style={{ gridTemplateColumns: g, fontSize: 14 }}>{r.map((c, j) => <span key={j} style={{ wordBreak: 'break-word' }}>{c}</span>)}</div>)}</div></div>;
            })()}
          </section>
          <section style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(280px,100%),1fr))', gap: 28 }}>
            <div><h2 className="rule" style={{ marginBottom: 8 }}>3 · Impact</h2><Rows items={[['Impact class', v.impact_class], ['Affects decisions about', v.impact.affects ?? '—'], ['Personal data', v.impact.personalData ?? '—']]} /></div>
            <div><h2 className="rule" style={{ marginBottom: 8 }}>4 · Destination</h2><Rows items={[['Destination', destLabel(v.destination)], ['Write mode', 'Replace by run_id'], ['Extra columns', 'run_id, source_url, extracted_at']]} /></div>
          </section>
        </div>
        <form className="card" style={{ flex: '1 1 300px', minWidth: 0 }} onSubmit={(e) => e.preventDefault()} aria-label="Decision">
          <h2>Your decision</h2>
          {!open ? <p className="lede">This version is {v.state}.</p> : !canDecide ? <div className="note">You cannot decide this one. A second person with the Approver role must, and the Builder never approves their own version.</div> : (
            <>
              <fieldset style={{ margin: 0, padding: 0, border: 0 }}><legend className="muted" style={{ fontSize: 14, paddingBottom: 6 }}>Tick each part as you review it</legend>
                {PARTS.map((p, i) => <label className="chk" key={p}><input type="checkbox" checked={done[i]} onChange={() => setDone(done.map((d, j) => (j === i ? !d : d)))} />{p}</label>)}</fieldset>
              <label className="f" style={{ fontSize: 14 }}>Reason (kept in the audit log)<textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
              {msg && <div className="err" role="alert">{msg}</div>}
              <div className="c-actions">
                <button className="btn primary" style={{ flex: '1 1 150px' }} disabled={!all || !reason.trim()} onClick={() => decide('approve')}>Approve v{v.n}</button>
                <button className="btn danger" style={{ flex: '1 1 110px' }} disabled={!reason.trim()} onClick={() => decide('reject')}>Reject</button>
              </div>
              <p className="muted" style={{ margin: 0, fontSize: 13, lineHeight: 1.5 }}>{all && reason.trim() ? 'Approving saves this version as an immutable snapshot and uses it from the next schedule.' : 'Approve unlocks when all four parts are ticked and a reason is written.'}</p>
            </>
          )}
        </form>
      </div>
    </>
  );
}
