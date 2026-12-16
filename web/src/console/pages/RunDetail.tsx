import { useApi } from '../api';
import { dur, num, short, when } from '../util';
import { Loading } from '../ui';

interface Data {
  run: { id: number; rpa_id: number; rpa_name: string; destination: string; version_n: number; trigger: string; triggered_by_name: string | null; path: string; status: string; drift: boolean; started_at: string; duration_ms: number; tokens: number; cost_usd: number; rows: number; output_hash: string | null; worker: string; error: string | null };
  steps: { n: number; how: string; call: string; result: string; status: string; duration_ms: number }[];
  checks: { n: number; label: string; passed: boolean }[];
  audit: { seq: number; ts: string; event_type: string; detail: string }[];
}

export function RunDetail({ id }: { id: number }) {
  const { data, error } = useApi<Data>(`/runs/${id}`);
  if (!data) return <Loading error={error} />;
  const { run, steps, checks, audit } = data;
  const replayed = steps.filter((s) => s.how === 'replay' && s.status === 'ok').length;
  const label = run.status === 'failed' ? 'Failed' : run.drift ? 'Delivered after LLM repair' : 'Delivered by replay';
  const color = run.status === 'failed' ? '#B42318' : run.drift ? '#8A5300' : '#0B6B52';
  const facts: [string, string][] = [[dur(run.duration_ms), 'duration'], [num(run.tokens), 'LLM tokens'], [`$${Number(run.cost_usd).toFixed(2)}`, 'LLM cost'], [num(run.rows), 'rows delivered'], [`${replayed} / ${steps.length}`, 'steps replayed'], [run.output_hash ? short(run.output_hash) : '—', 'output hash']];
  return (
    <>
      <div className="c-head"><div>
        <a href={`#/rpa/${run.rpa_id}`} style={{ fontSize: 14, textDecoration: 'none' }}>← {run.rpa_name}</a>
        <h1>Run #{run.id} <span style={{ fontSize: 17, fontWeight: 600, color }}>{label}</span></h1>
        <p className="lede">{when(run.started_at)} · {run.trigger === 'manual' ? `started by ${run.triggered_by_name}` : 'started by schedule'} · version {run.version_n} · worker {run.worker}</p>
      </div></div>
      {run.error && <div className="err">{run.error}</div>}
      <section className="kpis" style={{ borderTop: '2px solid var(--ink)', paddingTop: 16 }} aria-label="Run facts">{facts.map(([v, k]) => <div key={k}><b style={{ fontSize: 22 }}>{v}</b><span>{k}</span></div>)}</section>
      <div className="cols">
        <section aria-label="Steps" style={{ flex: '1.7 1 520px', minWidth: 0 }}>
          <h2 style={{ marginBottom: 10 }}>Steps</h2>
          {steps.map((s, i) => (
            <div key={s.n}>
              {s.how === 'llm' && steps[i - 1]?.how !== 'llm' && <div className="note" style={{ margin: '10px 0' }}><b>Fell back to the LLM agent.</b> Credentials stay as placeholders.</div>}
              <div style={{ display: 'grid', gridTemplateColumns: '22px 1fr', gap: 14, padding: '12px 0', borderTop: '1px solid var(--line)' }}>
                <svg width="14" height="14" viewBox="0 0 14 14" style={{ marginTop: 5 }} role="img" aria-label={s.status === 'failed' ? 'Failed' : s.how === 'llm' ? 'LLM step' : 'Passed'}>
                  {s.status === 'failed' ? <rect x="1" y="1" width="12" height="12" fill="#B42318" /> : s.how === 'llm' ? <path d="M7 .5 13.5 7 7 13.5.5 7z" fill="#8A5300" /> : <circle cx="7" cy="7" r="6" fill="#0B6B52" />}
                </svg>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
                  <span className="muted" style={{ fontSize: 13 }}>{s.n} · {s.how === 'llm' ? 'LLM' : 'replay'} · {dur(s.duration_ms)}</span>
                  <span className="mono" style={{ fontSize: 14, lineHeight: 1.45, wordBreak: 'break-word' }}>{s.call}</span>
                  <span style={{ fontSize: 14, lineHeight: 1.4, color: s.status === 'failed' ? '#B42318' : 'var(--muted)' }}>{s.result}</span>
                </div>
              </div>
            </div>
          ))}
        </section>
        <aside style={{ flex: '1 1 300px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 28 }}>
          <section aria-label="Checks"><h2 style={{ marginBottom: 6 }}>Checks</h2>
            <div className="rows">{checks.map((c) => <div className="r" key={c.n}><span style={{ color: 'var(--ink)' }}>{c.label}</span><span style={{ color: c.passed ? '#0B6B52' : '#B42318' }}>{c.passed ? 'Passed' : 'Failed'}</span></div>)}</div></section>
          <section aria-label="Delivery"><h2 style={{ marginBottom: 6 }}>Delivered</h2>
            <div className="rows"><div className="r"><span>Destination</span><span className="mono" style={{ fontSize: 13 }}>{run.destination}</span></div><div className="r"><span>Rows</span><span className="mono" style={{ fontSize: 13 }}>{run.status === 'failed' ? 'none written' : num(run.rows)}</span></div><div className="r"><span>Lineage columns</span><span className="mono" style={{ fontSize: 13 }}>run_id, source_url, extracted_at</span></div></div></section>
          <section aria-label="Audit events"><div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 6 }}><h2>Audit events</h2><a href="#/audit" style={{ fontSize: 14, fontWeight: 600 }}>Open log</a></div>
            {audit.length === 0 && <p className="muted" style={{ fontSize: 14 }}>No audit events recorded for this run.</p>}
            {audit.map((a) => <div key={a.seq} style={{ display: 'flex', gap: 12, padding: '8px 0', borderTop: '1px solid var(--line)', fontSize: 14 }}><span className="mono muted" style={{ fontSize: 12, width: 44, paddingTop: 2 }}>{new Date(a.ts).toLocaleTimeString('en-GB', { timeZone: 'Asia/Dubai', hour: '2-digit', minute: '2-digit' })}</span><span style={{ lineHeight: 1.4 }}>{a.event_type} · {a.detail}</span></div>)}
          </section>
        </aside>
      </div>
    </>
  );
}
