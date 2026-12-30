import { useEffect, useState } from 'react';
import { api, useApi } from '../api';
import { Loading } from '../ui';

interface CheckRow { path: string; kind: 'equals' | 'minCount'; value: string }
interface Existing { version: { id: number; state: string; spec: any; impact: { affects?: string; personalData?: string }; impact_class: string; rpa_name: string; destination: string } }

const EXAMPLE = '{\n  "rows": [\n    { "item": "", "price": 0 }\n  ]\n}';

/** Create a draft (no versionId) or edit an open version (versionId). The same form for both. */
export function NewRpa({ versionId }: { versionId?: number }) {
  const existing = useApi<Existing>(versionId ? `/versions/${versionId}` : null);
  const [f, setF] = useState({ name: '', startUrl: '', instructions: '', output: EXAMPLE, credentialRef: '', destKind: 'table', destName: '', manual: false, time: '06:00', impactClass: 'low', affects: '', personalData: 'none', rowsPath: '' });
  const [checks, setChecks] = useState<CheckRow[]>([{ path: 'rows', kind: 'minCount', value: '1' }]);
  const [msg, setMsg] = useState(''), [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f, v: string | boolean) => setF((o) => ({ ...o, [k]: v }));

  useEffect(() => {
    const v = existing.data?.version; if (!v) return;
    const s = v.spec, [kind, ...n] = String(s.destination ?? 'table:').split(':');
    setF((o) => ({ ...o, name: v.rpa_name, startUrl: s.start_url ?? '', instructions: s.instructions ?? '', output: JSON.stringify(s.output_schema ?? {}, null, 2), credentialRef: s.credential_ref ?? '', destKind: kind, destName: n.join(':'), impactClass: v.impact_class, affects: v.impact?.affects ?? '', personalData: v.impact?.personalData ?? 'none', rowsPath: s.rows_path ?? '' }));
    setChecks((s.check_defs ?? []).map((c: any) => ({ path: c.path, kind: c.equals !== undefined ? 'equals' : 'minCount', value: String(c.equals ?? c.minCount) })));
  }, [existing.data]);
  if (versionId && !existing.data) return <Loading error={existing.error} />;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setMsg(''); setBusy(true);
    try {
      const checkDefs = checks.filter((c) => c.path.trim()).map((c) => (c.kind === 'minCount' ? { path: c.path.trim(), minCount: Number(c.value) } : { path: c.path.trim(), equals: Number.isNaN(Number(c.value)) || c.value.trim() === '' ? c.value : Number(c.value) }));
      const body = { name: f.name, startUrl: f.startUrl, instructions: f.instructions, outputSchema: f.output, checks: checkDefs, credentialRef: f.credentialRef, rowsPath: f.rowsPath,
        destination: f.destKind === 'none' ? 'none' : `${f.destKind}:${f.destName}`, scheduleTime: f.manual ? null : f.time, impactClass: f.impactClass, affects: f.affects, personalData: f.personalData };
      if (versionId) { await api(`/versions/${versionId}/spec`, { method: 'PUT', body }); location.hash = `#/draft/${versionId}`; }
      else { const r = await api<{ versionId: number }>('/rpas', { method: 'POST', body }); location.hash = `#/draft/${r.versionId}`; }
    } catch (err) { setMsg((err as Error).message); setBusy(false); }
  };

  return (
    <>
      <div className="c-head"><div>
        {versionId && <a href={`#/draft/${versionId}`} style={{ fontSize: 14, textDecoration: 'none' }}>← Back to the draft</a>}
        <h1>{versionId ? `Edit ${f.name}` : 'New RPA'}</h1>
        <p className="lede">Describe the job. Nothing runs on a schedule until a dry run passes and a second person approves it.</p>
      </div></div>
      <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 26, maxWidth: 760 }}>
        <Field label="Name" hint="Shown everywhere. Say what it produces.">{!versionId ? <input type="text" required value={f.name} onChange={(e) => set('name', e.target.value)} placeholder="Weekly price survey" /> : <span style={{ fontSize: 15 }}>{f.name}</span>}</Field>
        <Field label="Start URL"><input type="text" required value={f.startUrl} onChange={(e) => set('startUrl', e.target.value)} placeholder="https://shop.example/prices" /></Field>
        <Field label="What should it do?" hint="One step per line, in plain words: sign in, choose a filter, open a tab, read a table."><textarea rows={5} value={f.instructions} onChange={(e) => set('instructions', e.target.value)} placeholder={'Sign in\nSet the region filter to GCC\nRead every row of the results table'} /></Field>
        <Field label="Output" hint="A JSON Schema, or just an example of what you want back. The agent returns data in exactly this shape."><textarea className="mono" rows={7} required value={f.output} onChange={(e) => set('output', e.target.value)} style={{ fontSize: 13 }} /></Field>
        <Field label="Rows live at" hint="The path to the list of rows in the output, for counting and delivery. Leave empty to use the first list."><input type="text" value={f.rowsPath} onChange={(e) => set('rowsPath', e.target.value)} placeholder="rows" /></Field>

        <fieldset style={{ margin: 0, padding: 0, border: 0 }}>
          <legend style={{ fontWeight: 600, fontSize: 15, paddingBottom: 4 }}>Checks on the result</legend>
          <p className="muted" style={{ margin: '0 0 8px', fontSize: 13 }}>A run only delivers data that passes these. Example: <span className="mono">filters.region</span> equals <span className="mono">GCC</span>, <span className="mono">rows</span> has at least 1.</p>
          {checks.map((c, i) => (
            <div key={i} className="c-actions" style={{ marginBottom: 8, alignItems: 'flex-end' }}>
              <label className="f" style={{ flex: '2 1 180px' }}>Path<input type="text" value={c.path} onChange={(e) => setChecks(checks.map((x, j) => (j === i ? { ...x, path: e.target.value } : x)))} /></label>
              <label className="f">Rule<select value={c.kind} onChange={(e) => setChecks(checks.map((x, j) => (j === i ? { ...x, kind: e.target.value as CheckRow['kind'] } : x)))}><option value="minCount">has at least N items</option><option value="equals">equals</option></select></label>
              <label className="f" style={{ flex: '1 1 100px' }}>Value<input type="text" value={c.value} onChange={(e) => setChecks(checks.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} /></label>
              <button type="button" className="btn" aria-label={`Remove check ${i + 1}`} onClick={() => setChecks(checks.filter((_, j) => j !== i))}>Remove</button>
            </div>))}
          <button type="button" className="btn" onClick={() => setChecks([...checks, { path: '', kind: 'equals', value: '' }])}>Add a check</button>
        </fieldset>

        <Field label="Sign-in" hint="The name of a stored credential. The password never reaches the model or the logs. Leave empty if the site needs no sign-in."><input type="text" value={f.credentialRef} onChange={(e) => set('credentialRef', e.target.value)} placeholder="shop-readonly" /></Field>

        <div className="c-actions" style={{ alignItems: 'flex-end' }}>
          <label className="f">Deliver to<select value={f.destKind} onChange={(e) => set('destKind', e.target.value)}><option value="table">database table</option><option value="file">JSON file</option><option value="none">nowhere (record only)</option></select></label>
          {f.destKind !== 'none' && <label className="f" style={{ flex: '1 1 200px' }}>Name<input type="text" required value={f.destName} onChange={(e) => set('destName', e.target.value.toLowerCase())} pattern="[a-z][a-z0-9_]{0,40}" title="Lowercase letters, digits and _, starting with a letter" placeholder="prices" /></label>}
        </div>

        {!versionId && (
          <div className="c-actions" style={{ alignItems: 'flex-end' }}>
            <label className="f">Runs<select value={f.manual ? 'manual' : 'daily'} onChange={(e) => set('manual', e.target.value === 'manual')}><option value="daily">every day at</option><option value="manual">only when I start it</option></select></label>
            {!f.manual && <label className="f">Time<input type="text" value={f.time} onChange={(e) => set('time', e.target.value)} pattern="([01][0-9]|2[0-3]):[0-5][0-9]" title="24-hour time like 06:30" style={{ width: 110 }} /></label>}
          </div>)}

        <fieldset style={{ margin: 0, padding: 0, border: 0 }}>
          <legend style={{ fontWeight: 600, fontSize: 15, paddingBottom: 8 }}>Impact</legend>
          <div className="c-actions" style={{ alignItems: 'flex-end' }}>
            <label className="f">Impact class<select value={f.impactClass} onChange={(e) => set('impactClass', e.target.value)}><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select></label>
            <label className="f">Personal data<select value={f.personalData} onChange={(e) => set('personalData', e.target.value)}><option value="none">None</option><option value="some">Some</option></select></label>
            <label className="f" style={{ flex: '1 1 260px' }}>What does the result affect?<input type="text" value={f.affects} onChange={(e) => set('affects', e.target.value)} placeholder="My weekly price report" /></label>
          </div>
        </fieldset>

        {msg && <div className="err" role="alert">{msg}</div>}
        <div className="c-actions"><button className="btn primary" disabled={busy}>{versionId ? 'Save changes' : 'Create draft'}</button></div>
      </form>
    </>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}><span style={{ fontWeight: 600, fontSize: 15 }}>{label}</span>{hint && <span className="muted" style={{ fontSize: 13, lineHeight: 1.4 }}>{hint}</span>}{children}</label>;
}
