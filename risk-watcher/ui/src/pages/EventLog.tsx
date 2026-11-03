import { useEffect, useMemo, useState } from 'react';
import { api, type Facets, type Relevance, type RiskEvent } from '../api';
import { DomainTag, Empty, Icon, RelevanceBadge, Spinner, StatusTag } from '../components/ui';
import { eventLabels, fmtDate, useT } from '../i18n';

const LEVELS: Relevance[] = ['High', 'Medium', 'Low'];

export function EventLog({ onOpen, version }: { onOpen: (id: string) => void; version: number }) {
  const { t, lang } = useT();
  const [q, setQ] = useState('');
  const [levels, setLevels] = useState<Relevance[]>(['High', 'Medium']);
  const [domain, setDomain] = useState('');
  const [status, setStatus] = useState('');
  const [days, setDays] = useState('30');
  const [rows, setRows] = useState<RiskEvent[] | null>(null);
  const [facets, setFacets] = useState<Facets | null>(null);
  const [error, setError] = useState('');

  const params = useMemo(() => ({ q: q.trim() || undefined, relevance: levels.join(',') || undefined, domain: domain || undefined, status: status || undefined, days: days || undefined }), [q, levels, domain, status, days]);

  useEffect(() => {
    const h = setTimeout(() => {
      api.events(params).then((r) => { setRows(r.events); setFacets(r.facets); setError(''); }).catch((e) => setError(String(e.message)));
    }, q ? 250 : 0);
    return () => clearTimeout(h);
  }, [params, version, q]);

  const toggle = (l: Relevance) => setLevels((cur) => (cur.includes(l) ? cur.filter((x) => x !== l) : [...cur, l]));

  return (
    <div className="page">
      <div className="toolbar">
        <label className="search">
          <Icon name="search" size={16} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t.search} />
        </label>
        <div className="seg">
          {LEVELS.map((l) => (
            <button key={l} className={levels.includes(l) ? 'active' : ''} onClick={() => toggle(l)}>
              <RelevanceBadge level={l} compact />{l === 'High' ? t.high : l === 'Medium' ? t.medium : t.low}
              {facets && <span className="seg-n">{facets.uae_relevance[l] ?? 0}</span>}
            </button>
          ))}
        </div>
        <select value={domain} onChange={(e) => setDomain(e.target.value)} aria-label={t.allDomains}>
          <option value="">{t.allDomains}</option>
          {['Food', 'Animal', 'Plant'].map((d) => <option key={d} value={d}>{t.domains[d]}</option>)}
        </select>
        <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label={t.allStatuses}>
          <option value="">{t.allStatuses}</option>
          {['New', 'Follow-up', 'False positive', 'Closed'].map((s) => <option key={s} value={s}>{t.statuses[s]}</option>)}
        </select>
        <select value={days} onChange={(e) => setDays(e.target.value)} aria-label={t.anyTime}>
          <option value="7">{t.lastNDays(7)}</option>
          <option value="30">{t.lastNDays(30)}</option>
          <option value="90">{t.lastNDays(90)}</option>
          <option value="">{t.anyTime}</option>
        </select>
        <a className="btn btn-ghost push" href="/api/export.csv"><Icon name="download" size={16} />{t.export}</a>
      </div>

      {error && <div className="notice notice-error">{error}</div>}
      {!rows ? <div className="center-pad"><Spinner size={22} /></div> : rows.length === 0 ? (
        <Empty icon="search" title={t.empty} />
      ) : (
        <div className="table-wrap panel">
          <table className="table">
            <thead>
              <tr>
                <th>ID</th>
                <th>{t.relevance}</th>
                <th>{t.domain}</th>
                <th>{t.hazard}</th>
                <th>{t.product}</th>
                <th>{t.origin}</th>
                <th className="num">{t.sources}</th>
                <th>{t.lastUpdated}</th>
                <th>{t.status}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((e) => { const L = eventLabels(e, lang); return (
                <tr key={e.event_id} onClick={() => onOpen(e.event_id)} tabIndex={0} onKeyDown={(k) => k.key === 'Enter' && onOpen(e.event_id)}>
                  <td className="mono small">{e.event_id}</td>
                  <td><RelevanceBadge level={e.uae_relevance} /></td>
                  <td><DomainTag domain={e.domain} /></td>
                  <td className="strong">
                    {L.hazard}
                    {e.analyst_note && <div className="muted small clamp">✎ {e.analyst_note}</div>}
                  </td>
                  <td>{L.subject || '—'}</td>
                  <td>{L.origin || '—'}</td>
                  <td className="num">{e.source_ids.length}</td>
                  <td className="small">{fmtDate(e.last_updated, lang)}</td>
                  <td><StatusTag status={e.analyst_status} /></td>
                </tr>
              ); })}
            </tbody>
          </table>
        </div>
      )}
      {rows && <div className="muted small foot-note">{rows.length} {t.events}</div>}
    </div>
  );
}
