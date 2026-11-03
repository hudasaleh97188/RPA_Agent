import { Fragment, useEffect, useState } from 'react';
import { api, type RunReport } from '../api';
import { Empty, Icon, MethodTag, Spinner } from '../components/ui';
import { fmtTime, useT } from '../i18n';

function duration(r: RunReport) {
  if (!r.finished_at) return '—';
  const s = Math.round((new Date(r.finished_at).getTime() - new Date(r.started_at).getTime()) / 1000);
  return s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`;
}

export function Runs({ version, onTeams }: { version: number; onTeams: (runId: string) => void }) {
  const { t, lang } = useT();
  const [runs, setRuns] = useState<RunReport[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    api.runs().then((r) => setRuns(r.runs));
  }, [version]);

  if (!runs) return <div className="center-pad"><Spinner size={22} /></div>;
  if (!runs.length) return <div className="page"><Empty icon="runs" title={t.noRun} sub={t.noRunSub} /></div>;

  return (
    <div className="page">
      <div className="table-wrap panel">
        <table className="table">
          <thead>
            <tr>
              <th />
              <th>{t.started}</th>
              <th>{t.status}</th>
              <th>{t.trigger}</th>
              <th>{t.llm}</th>
              <th className="num">{t.sources}</th>
              <th className="num">{t.itemsFetched}</th>
              <th className="num">{t.high}</th>
              <th className="num">{t.medium}</th>
              <th className="num">{t.low}</th>
              <th>{t.duration}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {runs.map((r) => (
              <Fragment key={r.run_id}>
                <tr onClick={() => setOpen(open === r.run_id ? null : r.run_id)} className={open === r.run_id ? 'is-open' : ''}>
                  <td><Icon name="chevron" size={14} className={`chev ${open === r.run_id ? 'down' : ''}`} /></td>
                  <td>{fmtTime(r.started_at, lang)}<div className="mono small muted">{r.run_id}</div></td>
                  <td><span className={`run-status run-${r.status}`}>{r.status === 'running' && <Spinner size={11} />}{r.status}</span></td>
                  <td>{r.trigger}</td>
                  <td>{r.llm}</td>
                  <td className="num">{r.sources_ok}/{r.sources_ok + r.sources_failed}</td>
                  <td className="num">{r.items_fetched}</td>
                  <td className="num strong t-high">{r.counts.High}</td>
                  <td className="num strong t-medium">{r.counts.Medium}</td>
                  <td className="num">{r.counts.Low}</td>
                  <td>{duration(r)}</td>
                  <td>
                    {r.status === 'succeeded' && (
                      <button className="icon-btn" title={t.teamsPreview} onClick={(e) => { e.stopPropagation(); onTeams(r.run_id); }}>
                        <Icon name="teams" size={16} />
                      </button>
                    )}
                  </td>
                </tr>
                {open === r.run_id && (
                  <tr className="sub-row">
                    <td colSpan={12}>
                      {r.error && <div className="notice notice-warn small">{r.error}</div>}
                      <div className="health-table">
                        {r.health.map((h) => (
                          <div key={h.source_id} className={`hrow hrow-${h.status}`}>
                            <i className={`dot dot-${h.status}`} />
                            <span className="strong">{h.name}</span>
                            <MethodTag method={h.method} />
                            <span className="num">{h.items}</span>
                            <span className="muted small">{h.duration_s}s</span>
                            <span className="muted small clamp" title={h.error}>{h.error}</span>
                          </div>
                        ))}
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
