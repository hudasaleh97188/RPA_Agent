import { useEffect, useState } from 'react';
import { api, type AnalystStatus, type RawItem, type RiskEvent } from '../api';
import { ago, eventLabels, fmtDate, fmtTime, useT } from '../i18n';
import { DomainTag, Icon, Overlay, RelevanceBadge, Spinner, StatusTag } from './ui';

const STATUSES: AnalystStatus[] = ['New', 'Follow-up', 'False positive', 'Closed'];

export function EventDrawer({ id, onClose, onChanged }: { id: string | null; onClose: () => void; onChanged: (e: RiskEvent) => void }) {
  const { t, lang } = useT();
  const [data, setData] = useState<{ event: RiskEvent; items: RawItem[] } | null>(null);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!id) return;
    setData(null);
    setError('');
    api.event(id).then((d) => { setData(d); setNote(d.event.analyst_note); }).catch((e) => setError(String(e.message ?? e)));
  }, [id]);

  const patch = async (body: { analyst_status?: AnalystStatus; analyst_note?: string }) => {
    if (!data) return;
    setSaving('saving');
    try {
      const { event } = await api.patchEvent(data.event.event_id, body);
      setData({ ...data, event });
      onChanged(event);
      setSaving('saved');
      setTimeout(() => setSaving('idle'), 1500);
    } catch (e) {
      setError(String((e as Error).message));
      setSaving('idle');
    }
  };

  const e = data?.event;
  return (
    <Overlay open={!!id} onClose={onClose} title={e ? <span className="mono">{e.event_id}</span> : id}>
      {error && <div className="notice notice-error">{error}</div>}
      {!e && !error && <div className="center-pad"><Spinner size={22} /></div>}
      {e && (
        <div className="detail">
          <div className="detail-tags">
            <RelevanceBadge level={e.uae_relevance} />
            <DomainTag domain={e.domain} />
            <StatusTag status={e.analyst_status} />
          </div>
          <h2 className="detail-title">{eventLabels(e, lang).hazard}</h2>
          <p className="detail-why"><Icon name="spark" size={15} />{e.relevance_reason}</p>

          <dl className="facts">
            {e.product && (<><dt>{t.product}</dt><dd>{e.product}</dd></>)}
            {e.species && (<><dt>{t.species}</dt><dd>{e.species}</dd></>)}
            <dt>{t.origin}</dt><dd>{eventLabels(e, lang).origin || '—'}</dd>
            <dt>{t.affected}</dt><dd>{e.affected_countries.length ? e.affected_countries.join(', ') : '—'}</dd>
            <dt>{t.firstSeen}</dt><dd>{fmtDate(e.first_seen, lang)}</dd>
            <dt>{t.lastUpdated}</dt><dd>{fmtTime(e.last_updated, lang)}</dd>
          </dl>

          <section className="detail-block">
            <h3>{t.summaryAr}</h3>
            <p className="summary-ar big" dir="rtl" lang="ar">{e.summary_ar || '—'}</p>
            <h3>{t.summaryEn}</h3>
            <p className="summary-en big" dir="ltr" lang="en">{e.summary_en || '—'}</p>
          </section>

          <section className="detail-block">
            <h3>{t.status}</h3>
            <div className="seg">
              {STATUSES.map((s) => (
                <button key={s} className={e.analyst_status === s ? 'active' : ''} onClick={() => patch({ analyst_status: s })} disabled={saving === 'saving'}>
                  {t.statuses[s]}
                </button>
              ))}
            </div>
            <label className="field">
              <span>{t.note}</span>
              <textarea rows={3} value={note} onChange={(ev) => setNote(ev.target.value)} placeholder="e.g. Check import permits for this establishment" />
            </label>
            <div className="row-end">
              {saving === 'saved' && <span className="ok-text"><Icon name="check" size={15} />{t.saved}</span>}
              <button className="btn" onClick={() => patch({ analyst_note: note })} disabled={saving === 'saving' || note === e.analyst_note}>
                {saving === 'saving' ? <Spinner /> : null}{t.save}
              </button>
            </div>
          </section>

          <section className="detail-block">
            <h3>{t.rawItems} <span className="count">{data!.items.length}</span></h3>
            <ul className="items">
              {data!.items.map((it) => (
                <li key={it.id}>
                  <div className="item-head">
                    <span className="item-source">{it.source_name}</span>
                    <span className="muted">{ago(it.published_at ?? it.fetched_at, lang)}</span>
                    {it.classification && <span className="muted small">· {t.classifiedBy} {it.classification.method}</span>}
                  </div>
                  <a href={it.url} target="_blank" rel="noreferrer" className="item-title" dir="auto">{it.title}</a>
                  {it.text && <p className="item-text" dir="auto">{it.text.slice(0, 320)}{it.text.length > 320 ? '…' : ''}</p>}
                </li>
              ))}
            </ul>
          </section>
        </div>
      )}
    </Overlay>
  );
}
