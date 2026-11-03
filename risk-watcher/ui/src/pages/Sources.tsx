import { useEffect, useState } from 'react';
import { api, type SourceRow } from '../api';
import { Icon, MethodTag, Overlay, Spinner } from '../components/ui';
import { ago, useT } from '../i18n';

type TestResult = Awaited<ReturnType<typeof api.testSource>>;

export function Sources({ version }: { version: number }) {
  const { t, lang } = useT();
  const [rows, setRows] = useState<SourceRow[] | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const [result, setResult] = useState<{ src: SourceRow; res?: TestResult; error?: string } | null>(null);

  useEffect(() => {
    api.sources().then((r) => setRows(r.sources));
  }, [version]);

  const test = async (src: SourceRow) => {
    setTesting(src.id);
    try {
      const res = await api.testSource(src.id);
      setResult({ src, res });
    } catch (e) {
      setResult({ src, error: String((e as Error).message) });
    } finally {
      setTesting(null);
    }
  };

  if (!rows) return <div className="center-pad"><Spinner size={22} /></div>;
  const counts = {
    ok: rows.filter((r) => r.state.last_status === 'ok' || r.state.last_status === 'fallback').length,
    failed: rows.filter((r) => r.state.last_status === 'failed').length,
    never: rows.filter((r) => !r.state.last_status).length,
  };
  const groups = ['P1', 'P2', 'P3'] as const;

  return (
    <div className="page">
      <div className="source-summary">
        <span className="chip chip-ok"><i className="dot dot-ok" />{counts.ok} ok</span>
        <span className="chip chip-bad"><i className="dot dot-failed" />{counts.failed} {t.failed.toLowerCase()}</span>
        <span className="chip"><i className="dot" />{counts.never} {t.never}</span>
        <span className="muted small push">{rows.length} sources · Crawl4AI renders and cleans every scraped page; APIs and feeds are fetched directly</span>
      </div>
      {groups.map((p) => (
        <section key={p}>
          <h2 className="group-h"><span className={`prio prio-${p.toLowerCase()}`}>{p}</span>{p === 'P1' ? 'Must work for launch' : p === 'P2' ? 'Important' : 'Nice to have'}</h2>
          <div className="source-grid">
            {rows.filter((r) => r.priority === p).map((s) => {
              const st = s.state.last_status ?? (s.enabled ? 'never' : 'disabled');
              return (
                <div key={s.id} className={`source-card ${!s.enabled ? 'is-disabled' : ''}`}>
                  <div className="source-top">
                    <i className={`dot dot-${st}`} title={st} />
                    <span className="source-name">{s.name}</span>
                    <MethodTag method={s.method} />
                  </div>
                  <div className="source-meta">
                    <span>{s.domain}</span>
                    <span>{(s.lang ?? []).join('/').toUpperCase()}</span>
                    {s.has_fallback && <span className="tag-soft">+{t.fallback}</span>}
                    {s.prefiltered && <span className="tag-soft">{t.prefiltered}</span>}
                    {!s.enabled && <span className="tag-soft">{t.disabled}</span>}
                  </div>
                  <div className="source-access">{s.access}</div>
                  <div className="source-foot">
                    <span className="muted small">
                      {t.lastSuccess}: {s.state.last_success_at ? ago(s.state.last_success_at, lang) : t.never}
                      {typeof s.state.last_items === 'number' && s.state.last_status ? ` · ${s.state.last_items} items` : ''}
                    </span>
                    <button className="btn btn-sm" onClick={() => test(s)} disabled={testing !== null}>
                      {testing === s.id ? <><Spinner size={12} />{t.testing}</> : <><Icon name="play" size={13} />{t.test}</>}
                    </button>
                  </div>
                  {s.state.last_status === 'failed' && s.state.last_error && <div className="source-err" title={s.state.last_error}>{s.state.last_error}</div>}
                </div>
              );
            })}
          </div>
        </section>
      ))}

      <Overlay open={!!result} onClose={() => setResult(null)} kind="modal" wide title={result?.src.name}>
        {result?.error && <div className="notice notice-error">{result.error}</div>}
        {result?.res && (
          <>
            <div className={`notice ${result.res.health.status === 'failed' ? 'notice-error' : 'notice-ok'}`}>
              {result.res.health.status.toUpperCase()} · {result.res.health.items} items · {result.res.health.duration_s}s · <MethodTag method={result.res.health.method} />
              {result.res.health.error && <div className="small">{result.res.health.error}</div>}
            </div>
            <ul className="items">
              {result.res.items.map((it) => (
                <li key={it.url}>
                  <div className="item-head">
                    <span className={`chip ${it.passes_filter ? 'chip-ok' : ''}`}>{it.passes_filter ? t.passes : t.filtered}</span>
                    <span className="muted small">{it.filter_reason}</span>
                    {it.published_at && <span className="muted small">· {ago(it.published_at, lang)}</span>}
                  </div>
                  <a className="item-title" href={it.url} target="_blank" rel="noreferrer" dir="auto">{it.title}</a>
                </li>
              ))}
            </ul>
          </>
        )}
      </Overlay>
    </div>
  );
}
