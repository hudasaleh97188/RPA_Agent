import type { RiskEvent } from '../api';
import { eventLabels, fmtDate, plural, useT } from '../i18n';
import { DomainTag, Icon, RelevanceBadge, StatusTag } from './ui';

export function EventCard({ e, onOpen }: { e: RiskEvent; onOpen: (id: string) => void }) {
  const { t, lang } = useT();
  const L = eventLabels(e, lang);
  return (
    <article className={`event-card rel-border-${e.uae_relevance.toLowerCase()}`}>
      <header className="event-card-head">
        <div className="event-card-tags">
          <RelevanceBadge level={e.uae_relevance} />
          <DomainTag domain={e.domain} />
          {e.analyst_status !== 'New' ? <StatusTag status={e.analyst_status} /> : <span className={`pill ${e.is_new_in_run ? 'pill-new' : ''}`}>{e.is_new_in_run ? t.newBadge : t.updatedBadge}</span>}
        </div>
        <button className="event-id" onClick={() => onOpen(e.event_id)} title={e.event_id}>{e.event_id}</button>
      </header>
      <button className="event-title" onClick={() => onOpen(e.event_id)}>{L.hazard}</button>
      <div className="event-facts">
        {L.subject && <span><Icon name={e.species ? 'animal' : 'food'} size={14} />{L.subject}</span>}
        {L.origin && <span><Icon name="globe" size={14} />{L.origin}</span>}
        <span><Icon name="clock" size={14} />{fmtDate(e.last_updated, lang)}</span>
        <span><Icon name="sources" size={14} />{plural(e.source_ids.length, t.sourceOne, t.sourceMany)}</span>
      </div>
      <div className="summary-pair">
        <p className="summary-ar" dir="rtl" lang="ar">{e.summary_ar}</p>
        <p className="summary-en" dir="ltr" lang="en">{e.summary_en}</p>
      </div>
      <footer className="event-card-foot">
        <span className="why"><Icon name="spark" size={14} />{e.relevance_reason}</span>
        <span className="links">
          {(e.links ?? []).slice(0, 3).map((l) => (
            <a key={l.url} href={l.url} target="_blank" rel="noreferrer" title={l.title}>
              <Icon name="link" size={13} />{l.source}
            </a>
          ))}
        </span>
      </footer>
    </article>
  );
}

export function EventRow({ e, onOpen }: { e: RiskEvent; onOpen: (id: string) => void }) {
  const { lang } = useT();
  const L = eventLabels(e, lang);
  const link = e.links?.[0];
  return (
    <li className="event-row">
      <RelevanceBadge level={e.uae_relevance} compact />
      <button className="event-row-main" onClick={() => onOpen(e.event_id)}>
        <span className="event-row-title">{[L.hazard, L.subject, L.origin].filter(Boolean).join(' · ')}</span>
        <span className="event-row-sub">{e.relevance_reason} · {fmtDate(e.last_updated, lang, { day: 'numeric', month: 'short' })}</span>
      </button>
      {link && (
        <a className="icon-btn" href={link.url} target="_blank" rel="noreferrer" title={link.source}>
          <Icon name="link" size={15} />
        </a>
      )}
    </li>
  );
}
