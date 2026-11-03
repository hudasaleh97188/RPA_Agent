import type { Overview } from '../api';
import { EventCard, EventRow } from '../components/EventCard';
import { Empty, Icon, Kpi } from '../components/ui';
import { ago, fmtDate, fmtTime, useT } from '../i18n';

function Trend({ data }: { data: Overview['trend'] }) {
  const { t, lang } = useT();
  const max = Math.max(1, ...data.map((d) => d.High + d.Medium + d.Low));
  const W = 560, H = 150, pad = 22, bw = (W - pad) / data.length;
  return (
    <div className="panel">
      <div className="panel-head">
        <h3>{t.trend}</h3>
        <div className="legend">
          <span><i className="sw sw-high" />{t.high}</span>
          <span><i className="sw sw-medium" />{t.medium}</span>
          <span><i className="sw sw-low" />{t.low}</span>
        </div>
      </div>
      <svg className="trend" viewBox={`0 0 ${W} ${H + 18}`} role="img" aria-label={t.trend}>
        {[0.5, 1].map((f) => (
          <g key={f}>
            <line x1={pad} x2={W} y1={H - (H - 8) * f} y2={H - (H - 8) * f} className="grid" />
            <text x={pad - 6} y={H - (H - 8) * f + 4} className="axis" textAnchor="end">{Math.round(max * f)}</text>
          </g>
        ))}
        <line x1={pad} x2={W} y1={H} y2={H} className="base" />
        {data.map((d, i) => {
          const x = pad + i * bw + bw * 0.18;
          const w = bw * 0.64;
          let y = H;
          const seg = (n: number, cls: string) => {
            const h = (n / max) * (H - 8);
            y -= h;
            return n > 0 ? <rect key={cls} x={x} y={y} width={w} height={Math.max(h - 1, 0)} rx={2} className={cls} /> : null;
          };
          const total = d.High + d.Medium + d.Low;
          return (
            <g key={d.date}>
              <title>{`${fmtDate(d.date, lang)} · ${t.high} ${d.High} · ${t.medium} ${d.Medium} · ${t.low} ${d.Low}`}</title>
              {seg(d.Low, 'bar-low')}
              {seg(d.Medium, 'bar-medium')}
              {seg(d.High, 'bar-high')}
              {total === 0 && <rect x={x} y={H - 2} width={w} height={2} className="bar-zero" />}
              {i % 2 === data.length % 2 && (
                <text x={x + w / 2} y={H + 14} className="axis" textAnchor="middle">{fmtDate(d.date, lang, { day: 'numeric', month: 'short' })}</text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export function Today({ ov, onOpen, onRun, onTeams, running }: { ov: Overview; onOpen: (id: string) => void; onRun: () => void; onTeams: () => void; running: boolean }) {
  const { t, lang } = useT();
  const d = ov.digest;
  const run = d.run;
  const total = run ? run.sources_ok + run.sources_failed : 0;

  if (!run) {
    return (
      <div className="page">
        <Empty icon="shield" title={t.noRun} sub={t.noRunSub} action={<button className="btn btn-primary" onClick={onRun} disabled={running}><Icon name="play" size={16} />{t.runNow}</button>} />
      </div>
    );
  }

  return (
    <div className="page">
      <div className="kpis">
        <Kpi tone="high" label={t.highRel} value={d.counts.High} sub={t.highSub} />
        <Kpi tone="medium" label={t.mediumRel} value={d.counts.Medium} sub={t.mediumSub} />
        <Kpi tone="low" label={t.lowLogOnly} value={d.low_count} />
        <Kpi tone={run.sources_failed ? 'warn' : 'ok'} label={t.sourcesOk} value={<>{run.sources_ok}<small>/{total}</small></>} sub={run.sources_failed ? `${run.sources_failed} ${t.failed.toLowerCase()}` : undefined} />
        <Kpi label={t.itemsFetched} value={run.items_fetched} sub={`${run.items_kept} ${t.riskSignals}`} />
        <Kpi label={t.newEvents} value={run.events_created} sub={`${run.events_updated} ${t.updated}`} />
      </div>

      <div className="today-grid">
        <section className="col-main">
          <div className="section-head">
            <h2><span className="rel-dot rel-high-dot" />{t.highRel}<span className="count">{d.high.length}</span></h2>
            <button className="btn btn-ghost" onClick={onTeams}><Icon name="teams" size={16} />{t.teamsPreview}</button>
          </div>
          {d.empty ? (
            <Empty icon="check" title={t.noRisks} sub={t.noRisksSub} />
          ) : d.high.length === 0 ? (
            <div className="panel muted pad">—</div>
          ) : (
            <div className="cards">{d.high.map((e) => <EventCard key={e.event_id} e={e} onOpen={onOpen} />)}</div>
          )}

          {d.medium.length > 0 && (
            <>
              <div className="section-head">
                <h2><span className="rel-dot rel-medium-dot" />{t.mediumRel}<span className="count">{d.medium.length}</span></h2>
              </div>
              <ul className="panel rows">{d.medium.map((e) => <EventRow key={e.event_id} e={e} onOpen={onOpen} />)}</ul>
            </>
          )}
        </section>

        <aside className="col-side">
          <Trend data={ov.trend} />
          <div className="panel">
            <div className="panel-head"><h3>{t.runHealth}</h3><span className="muted small">{ago(run.finished_at, lang)}</span></div>
            <div className="health-bar" aria-hidden="true">
              {run.health.map((h) => <span key={h.source_id} className={`hb hb-${h.status}`} title={`${h.name}: ${h.status}${h.error ? ` — ${h.error}` : ''}`} />)}
            </div>
            <dl className="mini-facts">
              <dt>{t.lastRun}</dt><dd>{fmtTime(run.started_at, lang)} · {run.trigger}</dd>
              <dt>{t.llm}</dt><dd>{run.llm === 'claude' ? `${t.claudeOn} · ${ov.model ?? ''}` : t.rulesOnly}</dd>
              <dt>{t.nextRun}</dt><dd>{ov.schedule.enabled ? fmtTime(ov.schedule.next, lang) : t.scheduleOff}</dd>
              <dt>{t.outputs}</dt>
              <dd>
                <span className={`chip ${ov.outputs.teams ? 'chip-ok' : ''}`}>Teams</span>
                <span className={`chip ${ov.outputs.sheets ? 'chip-ok' : ''}`}>Sheets</span>
                {run.published_teams && <span className="chip chip-ok"><Icon name="check" size={12} />{t.posted}</span>}
              </dd>
            </dl>
            {run.health.filter((h) => h.status === 'failed').length > 0 && (
              <ul className="failed-list">
                {run.health.filter((h) => h.status === 'failed').slice(0, 6).map((h) => (
                  <li key={h.source_id} title={h.error}><Icon name="alert" size={14} /><b>{h.name}</b><span className="muted">{h.error}</span></li>
                ))}
                {run.sources_failed > 6 && <li className="muted">+{run.sources_failed - 6} more · see Runs</li>}
              </ul>
            )}
            {run.error && <div className="notice notice-warn small">{run.error}</div>}
          </div>
          {ov.facets.origins.length > 0 && (
            <div className="panel">
              <div className="panel-head"><h3>{t.topOrigins}</h3><span className="muted small">{ov.facets.total} {t.events}</span></div>
              <ul className="bars">
                {ov.facets.origins.slice(0, 8).map((o) => (
                  <li key={o.country}>
                    <span>{o.country}</span>
                    <span className="bar-track"><span className="bar-fill" style={{ width: `${(o.n / ov.facets.origins[0].n) * 100}%` }} /></span>
                    <b>{o.n}</b>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
