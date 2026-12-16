import { useState } from 'react';

// PREVIEW. The live browser walk-through needs the worker and the Designer service (phase 3).
// The layout, wording and candidate-picking behaviour below are the approved design, with sample data.
const CANDS = [
  { n: 1, name: 'Export to Excel', l: 73, t: 12, w: 12, h: 5.5, why: 'Words match "Export" · top right · blue', score: 'best match' },
  { n: 2, name: 'Export to PDF', l: 86, t: 12, w: 11, h: 5.5, why: 'Words match "Export" · top right · grey', score: 'close' },
  { n: 3, name: 'Print', l: 73, t: 20, w: 8, h: 5.5, why: 'Top right · blue, no word match', score: 'weak' },
  { n: 4, name: 'Share link', l: 82, t: 20, w: 10, h: 5.5, why: 'Top right · grey, no word match', score: 'weak' },
];
const INTAKE: [string, string, boolean][] = [['Start URL', 'licensing-portal.example/register', false], ['Sign-in', 'Stored credential “licensing-svc”', false], ['Steps', '4 verified, 1 waiting, 1 not started', false], ['Filters', 'Region = GCC', false], ['Output fields', 'Needs your choice', true], ['Destination', 'Needs your choice', true], ['Schedule', 'Needs your choice', true], ['Owner and purpose', 'Mariam K. · register reporting', false], ['Impact class', 'Needs your choice', true]];

export function Designer() {
  const [sel, setSel] = useState(1);
  const picked = CANDS[sel - 1];
  return (
    <>
      <div className="c-head"><div>
        <span className="mono muted" style={{ fontSize: 13 }}>DRAFT · not saved as a version yet</span>
        <h1>New RPA</h1>
      </div>
        <ol aria-label="Lifecycle" style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 18px', margin: 0, padding: 0, listStyle: 'none', fontSize: 14, color: 'var(--muted)' }}>
          <li style={{ color: 'var(--ink)', fontWeight: 700 }}>● Draft</li><li>○ Verified</li><li>○ Dry run</li><li>○ Approved</li><li>○ Active</li>
        </ol>
      </div>
      <div className="note"><b>Preview with sample data.</b> The live walk-through in an isolated browser, the conversation and saving a draft arrive in phase 3. Nothing here is saved.</div>
      <div className="cols">
        <section aria-label="Conversation" style={{ flex: '1 1 380px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 22 }}>
          <div><h2 className="eyebrow rule" style={{ paddingBottom: 6 }}>Still to settle · 4 of 9</h2>
            <div className="rows">{INTAKE.map(([k, v, todo]) => <div className="r" key={k}><span>{k}</span><span style={{ color: todo ? '#8A5300' : 'var(--ink)', fontWeight: todo ? 700 : 500 }}>{v}</span></div>)}</div></div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ alignSelf: 'flex-end', maxWidth: '92%', background: '#17211D', color: '#fff', padding: '12px 14px', borderRadius: '10px 10px 2px 10px', fontSize: 15, lineHeight: 1.45 }}>Filter region to GCC, then export the table. The export button is blue, top right, something like "Export".</div>
            <div style={{ alignSelf: 'flex-start', maxWidth: '96%', background: '#fff', border: '1px solid var(--line)', padding: '12px 14px', borderRadius: '10px 10px 10px 2px', fontSize: 15, lineHeight: 1.45 }}>Steps 1–4 are verified. At the top right I found 4 buttons, and none of them is named just "Export". Pick the one you mean on the screenshot. I will not guess.</div>
          </div>
        </section>
        <section aria-label="Live walk-through" style={{ flex: '1.5 1 520px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
          <h2 className="eyebrow rule">Walk-through · step 5 of 6 · sample</h2>
          <div style={{ position: 'relative', aspectRatio: '16/10', background: '#fff', border: '1px solid #AEB6AC', borderRadius: 6, overflow: 'hidden' }}>
            <div style={{ position: 'absolute', inset: '0 0 auto 0', height: '7%', background: '#E4E7E1', display: 'flex', alignItems: 'center', padding: '0 2%' }}><span className="mono muted" style={{ fontSize: 11 }}>licensing-portal.example/register</span></div>
            {[[3, 12, 30, 5, '#D9DDD5'], [21, 21, 12, 7, '#C7CCC3']].map(([l, t, w, h, bg], i) => <div key={i} style={{ position: 'absolute', left: `${l}%`, top: `${t}%`, width: `${w}%`, height: `${h}%`, background: String(bg) }} />)}
            <div style={{ position: 'absolute', left: '3%', top: '34%', right: '3%', bottom: '4%', display: 'flex', flexDirection: 'column', gap: '3%' }}>{[0, 1, 2, 3, 4].map((i) => <div key={i} style={{ height: '9%', background: i % 2 ? '#EEF0EB' : '#E4E7E1' }} />)}</div>
            {CANDS.map((c) => { const on = c.n === sel, line = on ? '#0B5D4B' : '#8A5300'; return (
              <div key={c.n}>
                <div style={{ position: 'absolute', left: `${c.l}%`, top: `${c.t}%`, width: `${c.w}%`, height: `${c.h}%`, background: on ? 'rgba(11,93,75,.18)' : 'rgba(138,83,0,.10)', border: `2px solid ${line}` }} />
                <div className="mono" style={{ position: 'absolute', left: `${c.l}%`, top: `${c.t}%`, transform: 'translate(-30%,-95%)', background: line, color: '#fff', fontSize: 12, minWidth: 18, textAlign: 'center', padding: '1px 4px' }}>{c.n}</div>
              </div>); })}
          </div>
          <div>{CANDS.map((c) => (
            <button key={c.n} className={`cand${c.n === sel ? ' on' : ''}`} aria-pressed={c.n === sel} onClick={() => setSel(c.n)}>
              <span className="mono" style={{ fontSize: 13, width: 20 }}>{c.n}</span>
              <span style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 1 }}><span className="mono" style={{ fontSize: 14, fontWeight: 500 }}>button "{c.name}"</span><span className="muted" style={{ fontSize: 13 }}>{c.why}</span></span>
              <span style={{ fontSize: 13, fontWeight: 600, color: c.n === sel ? '#0B5D4B' : 'var(--muted)' }}>{c.score}</span>
            </button>))}</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', justifyContent: 'space-between', padding: '14px 16px', background: '#E4EBE6' }}>
            <div><div className="muted" style={{ fontSize: 13 }}>Will be saved as</div><div className="mono" style={{ fontSize: 14, fontWeight: 500 }}>click button "{picked.name}" · top-right toolbar</div></div>
            <button className="btn primary" disabled aria-disabled="true">Confirm and run step 5</button>
          </div>
        </section>
      </div>
    </>
  );
}
