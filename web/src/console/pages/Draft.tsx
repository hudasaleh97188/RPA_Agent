import { useEffect, useState } from 'react';
import { api, useApi, type Me } from '../api';
import { dur, num, destLabel } from '../util';
import { Loading, Rows } from '../ui';

interface Data {
  version: { id: number; rpa_id: number; n: number; state: string; spec: any; spec_hash: string; sample: any; impact_class: string; impact: any; rpa_name: string; destination: string; built_by: number; built_by_name: string };
  job: { id: number; trigger: string; status: string; error: string | null; run_id: number | null } | null;
  dryRun: { id: number; status: string; error: string | null; rows: number; duration_ms: number } | null;
  dryChecks: { label: string; passed: boolean }[];
}
const STEPS: [string, string][] = [['draft', 'Draft'], ['dry_run_passed', 'Dry run passed'], ['submitted', 'Submitted'], ['approved', 'Approved']];

export function Draft({ id, me }: { id: number; me: Me }) {
  const { data, error, reload } = useApi<Data>(`/versions/${id}`);
  const [msg, setMsg] = useState('');
  const working = data?.job && ['queued', 'running'].includes(data.job.status) && data.job.trigger === 'dry_run';
  useEffect(() => { if (!working) return; const t = setInterval(reload, 2000); return () => clearInterval(t); }, [working, reload]);
  if (!data) return <Loading error={error} />;
  const { version: v, job, dryRun, dryChecks } = data;
  const mine = me.id === v.built_by || me.role === 'admin';
  const editable = ['draft', 'dry_run_passed', 'rejected'].includes(v.state);
  const act = async (path: string) => { setMsg(''); try { await api(path, { method: 'POST' }); reload(); } catch (e) { setMsg((e as Error).message); } };
  const idx = Math.max(0, STEPS.findIndex(([k]) => k === v.state));
  const sample = v.sample && !Array.isArray(v.sample) ? v.sample as { columns: string[]; rows: string[][]; totalRows: number } : null;
  return (
    <>
      <div className="c-head"><div>
        <a href="#/" style={{ fontSize: 14, textDecoration: 'none' }}>← Overview</a>
        <h1>{v.rpa_name}, version {v.n}</h1>
        <p className="lede">Built by {v.built_by_name} · content hash <span className="mono">{v.spec_hash.slice(0, 8)}…{v.spec_hash.slice(-3)}</span></p>
      </div>
        <ol aria-label="Lifecycle" style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 18px', margin: 0, padding: 0, listStyle: 'none', fontSize: 14, color: 'var(--muted)' }}>
          {STEPS.map(([k, l], i) => <li key={k} style={i === idx ? { color: 'var(--ink)', fontWeight: 700 } : undefined}>{i <= idx ? '●' : '○'} {l}</li>)}
        </ol>
      </div>
      {v.state === 'rejected' && <div className="note">This version was rejected. Change it and run the dry run again.</div>}
      {msg && <div className="err" role="alert">{msg}</div>}

      <div className="cols" style={{ gap: 40 }}>
        <section style={{ flex: '1 1 420px', minWidth: 0 }} aria-label="Spec">
          <h2 className="rule" style={{ marginBottom: 8 }}>What it will do</h2>
          <Rows items={[['Start URL', <span className="mono" style={{ fontSize: 13, wordBreak: 'break-all' }}>{v.spec.start_url}</span>], ['Sign-in', v.spec.credential_ref ?? 'none'], ['Steps', <span style={{ whiteSpace: 'pre-line', fontWeight: 400 }}>{(v.spec.steps ?? []).join('\n') || '—'}</span>], ['Checks', <span style={{ whiteSpace: 'pre-line', fontWeight: 400 }}>{(v.spec.checks ?? []).join('\n') || 'none'}</span>], ['Deliver to', destLabel(v.destination)], ['Impact', `${v.impact_class}${v.impact?.affects ? ` · ${v.impact.affects}` : ''}`]]} />
          {mine && editable && <a className="btn" href={`#/draft/${id}/edit`} style={{ marginTop: 14 }}>Edit</a>}
        </section>

        <section style={{ flex: '1.3 1 480px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 16 }} aria-label="Dry run">
          <h2 className="rule">Dry run</h2>
          <p className="lede">A full run on the real site. It proves each step, records the replay baseline, and shows a sample of the data. Nothing is delivered.</p>
          {working && <div className="note" role="status">{job!.status === 'queued' ? 'Waiting for a worker…' : 'Running in an isolated browser…'}</div>}
          {!working && dryRun && (
            <>
              <div className={dryRun.status === 'success' && dryChecks.every((c) => c.passed) ? 'ok-band' : 'err'} role="status">
                <b>{dryRun.status === 'success' ? (dryChecks.every((c) => c.passed) ? 'Passed' : 'Ran, but a check failed') : 'Failed'}</b>
                <span style={{ marginLeft: 12, fontSize: 14 }}>{dryRun.status === 'success' ? `${num(dryRun.rows)} rows in ${dur(dryRun.duration_ms)}` : dryRun.error}</span>
              </div>
              <div className="rows">{dryChecks.map((c) => <div className="r" key={c.label}><span style={{ color: 'var(--ink)' }}>{c.label}</span><span style={{ color: c.passed ? '#0B6B52' : '#B42318' }}>{c.passed ? 'Passed' : 'Failed'}</span></div>)}</div>
              <a href={`#/run/${dryRun.id}`} style={{ fontWeight: 600 }}>See every step →</a>
            </>)}
          {sample && sample.rows.length > 0 && (
            <div className="tbl"><div style={{ minWidth: 0 }}>
              <div className="tr h" style={{ gridTemplateColumns: `repeat(${sample.columns.length}, minmax(0,1fr))` }}>{sample.columns.map((c) => <span key={c}>{c}</span>)}</div>
              {sample.rows.map((r, i) => <div className="tr" key={i} style={{ gridTemplateColumns: `repeat(${sample.columns.length}, minmax(0,1fr))`, fontSize: 14 }}>{r.map((c, j) => <span key={j} style={{ wordBreak: 'break-word' }}>{c}</span>)}</div>)}
              <p className="muted" style={{ margin: '8px 12px', fontSize: 13 }}>First {sample.rows.length} of {num(sample.totalRows)} rows</p>
            </div></div>)}
          <div className="c-actions">
            {mine && editable && <button className="btn" disabled={Boolean(working)} onClick={() => act(`/versions/${id}/dry-run`)}>{dryRun ? 'Run the dry run again' : 'Start the dry run'}</button>}
            {mine && v.state === 'dry_run_passed' && <button className="btn primary" onClick={() => act(`/versions/${id}/submit`)}>Submit for approval</button>}
            {v.state === 'submitted' && <a className="btn primary" href={`#/approvals/${id}`}>Open the approval</a>}
          </div>
          {v.state === 'submitted' && <p className="muted" style={{ margin: 0, fontSize: 13 }}>A second person with the Approver role has to approve it. It starts on its schedule after that.</p>}
        </section>
      </div>
    </>
  );
}
