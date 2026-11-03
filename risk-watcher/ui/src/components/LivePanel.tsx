import type { LiveEvent, SourceHealth } from '../api';
import { useT } from '../i18n';
import { Icon, Overlay, Spinner } from './ui';

export interface LiveState {
  running: boolean;
  runId: string | null;
  llm: string;
  stages: Record<string, { status: 'pending' | 'running' | 'done'; detail: string }>;
  sources: Record<string, SourceHealth>;
  logs: { message: string; level?: string; ts: string }[];
  result: LiveEvent | null;
}

export const STAGES = ['ingest', 'normalise', 'classify', 'group', 'summarise', 'publish'];

export const emptyLive = (): LiveState => ({
  running: false,
  runId: null,
  llm: '',
  stages: Object.fromEntries(STAGES.map((s) => [s, { status: 'pending', detail: '' }])),
  sources: {},
  logs: [],
  result: null,
});

export function reduceLive(s: LiveState, ev: LiveEvent): LiveState {
  switch (ev.type) {
    case 'run':
      return { ...emptyLive(), running: true, runId: ev.run_id, llm: ev.llm };
    case 'stage':
      return { ...s, running: true, stages: { ...s.stages, [ev.stage]: { status: ev.status, detail: ev.detail } } };
    case 'source':
      return { ...s, sources: { ...s.sources, [ev.source_id]: ev } };
    case 'log':
      return { ...s, logs: [...s.logs, { message: ev.message, level: ev.level, ts: ev.ts }].slice(-60) };
    case 'done':
      return { ...s, running: false, result: ev };
    default:
      return s;
  }
}

export function StageStepper({ live }: { live: LiveState }) {
  const { t } = useT();
  return (
    <ol className="stepper">
      {STAGES.map((st, i) => {
        const v = live.stages[st];
        return (
          <li key={st} className={`step step-${v.status}`}>
            <span className="step-dot">{v.status === 'done' ? <Icon name="check" size={13} /> : v.status === 'running' ? <Spinner size={12} /> : i + 1}</span>
            <span className="step-label">{t.stages[st]}</span>
            {v.detail && <span className="step-detail">{v.detail}</span>}
          </li>
        );
      })}
    </ol>
  );
}

export function LivePanel({ live, open, onClose }: { live: LiveState; open: boolean; onClose: () => void }) {
  const { t } = useT();
  const sources = Object.values(live.sources);
  const done = live.result?.type === 'done' ? live.result.report : null;
  return (
    <Overlay open={open} onClose={onClose} kind="modal" wide title={<span className="row-gap">{live.running ? <Spinner /> : <Icon name={done?.status === 'failed' ? 'alert' : 'check'} />}{t.liveRun}<span className="mono muted">{live.runId}</span></span>}>
      <StageStepper live={live} />
      {done && (
        <div className={`notice ${done.status === 'failed' ? 'notice-error' : 'notice-ok'}`}>
          {done.status === 'failed' ? `${t.failed}: ${done.error}` : `${t.done} · ${t.high} ${done.counts.High} · ${t.medium} ${done.counts.Medium} · ${t.low} ${done.counts.Low}`}
          {done.status !== 'failed' && done.error && <div className="small muted">{done.error}</div>}
        </div>
      )}
      <div className="live-grid">
        <div>
          <h3 className="section-h">{t.sources} <span className="count">{sources.filter((x) => x.status !== 'running').length}/{sources.length}</span></h3>
          <ul className="source-ticks">
            {sources.map((h) => (
              <li key={h.source_id} className={`tick tick-${h.status}`} title={h.error || ''}>
                <span className="tick-icon">{h.status === 'running' ? <Spinner size={11} /> : h.status === 'failed' ? <Icon name="x" size={12} /> : <Icon name="check" size={12} />}</span>
                <span className="tick-name">{h.name}</span>
                <span className="tick-n">{h.status === 'running' ? '' : h.items}</span>
              </li>
            ))}
          </ul>
        </div>
        <div>
          <h3 className="section-h">Log</h3>
          <ul className="log">
            {live.logs.length === 0 && <li className="muted">—</li>}
            {live.logs.map((l, i) => <li key={i} className={l.level ? `log-${l.level}` : ''}>{l.message}</li>)}
          </ul>
        </div>
      </div>
    </Overlay>
  );
}
