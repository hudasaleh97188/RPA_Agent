import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { api, type AdaptiveCard, type AdaptiveElement } from '../api';
import { useT } from '../i18n';
import { Icon, Overlay, Spinner } from './ui';

function md(text: string) {
  // Adaptive Cards support [label](url) links; render those and keep the rest as text.
  const parts: ReactNode[] = [];
  const re = /\[([^\]]+)\]\(([^)]+)\)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    parts.push(<a key={m.index} href={m[2]} target="_blank" rel="noreferrer">{m[1]}</a>);
    last = m.index + m[0].length;
  }
  parts.push(text.slice(last));
  return parts;
}

function El({ el }: { el: AdaptiveElement }) {
  switch (el.type) {
    case 'TextBlock':
      return (
        <div
          className={`ac-text ac-${(el.size ?? 'default').toLowerCase()} ${el.weight === 'Bolder' ? 'ac-bold' : ''} ${el.isSubtle ? 'ac-subtle' : ''} ${el.color ? `ac-${el.color.toLowerCase()}` : ''} ${el.separator ? 'ac-sep' : ''}`}
          style={{ textAlign: el.horizontalAlignment === 'Right' ? 'right' : undefined }}
          dir="auto"
        >
          {md(el.text ?? '')}
        </div>
      );
    case 'Container':
      return (
        <div className={`ac-container ${el.style ? `ac-style-${el.style}` : ''} ${el.separator ? 'ac-sep' : ''}`} dir={el.rtl ? 'rtl' : undefined}>
          {el.items?.map((c, i) => <El key={i} el={c} />)}
        </div>
      );
    case 'ColumnSet':
      return <div className="ac-columns">{el.columns?.map((c, i) => <div key={i} className="ac-column">{c.items?.map((x, j) => <El key={j} el={x} />)}</div>)}</div>;
    case 'FactSet':
      return (
        <dl className="ac-facts">
          {el.facts?.map((f, i) => (<Fragment key={i}><dt>{f.title}</dt><dd>{f.value}</dd></Fragment>))}
        </dl>
      );
    default:
      return null;
  }
}

export function TeamsPreview({ runId, open, onClose, canPost }: { runId: string | null; open: boolean; onClose: () => void; canPost: boolean }) {
  const { t } = useT();
  const [card, setCard] = useState<AdaptiveCard | null>(null);
  const [state, setState] = useState<'idle' | 'posting' | 'posted' | string>('idle');

  useEffect(() => {
    if (!open || !runId) return;
    setCard(null);
    setState('idle');
    api.teamsCard(runId).then((m) => setCard(m.attachments[0].content)).catch((e) => setState(String(e.message)));
  }, [open, runId]);

  const post = async () => {
    if (!runId) return;
    setState('posting');
    try {
      await api.publish(runId);
      setState('posted');
    } catch (e) {
      setState((e as Error).message);
    }
  };

  return (
    <Overlay open={open} onClose={onClose} kind="modal" wide title={<span className="row-gap"><Icon name="teams" />{t.teamsPreview}</span>}>
      <div className="teams-frame">
        <div className="teams-msg">
          <div className="teams-avatar"><Icon name="shield" size={18} /></div>
          <div className="teams-bubble">
            <div className="teams-sender">Risk Watcher <span>Workflows</span></div>
            {!card ? <div className="center-pad"><Spinner /></div> : (
              <div className="ac-card">
                {card.body.map((el, i) => <El key={i} el={el} />)}
                {card.actions?.map((a) => <a key={a.url} className="ac-action" href={a.url} target="_blank" rel="noreferrer">{a.title}</a>)}
              </div>
            )}
          </div>
        </div>
      </div>
      <div className="row-end">
        {state === 'posted' && <span className="ok-text"><Icon name="check" size={15} />{t.posted}</span>}
        {state !== 'idle' && state !== 'posting' && state !== 'posted' && <span className="err-text">{state}</span>}
        <button className="btn btn-primary" onClick={post} disabled={!canPost || state === 'posting' || !runId} title={canPost ? '' : 'TEAMS_WEBHOOK_URL is not set'}>
          {state === 'posting' ? <Spinner /> : <Icon name="teams" size={16} />}{t.postToTeams}
        </button>
      </div>
    </Overlay>
  );
}
