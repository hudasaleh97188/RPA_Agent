import { ReactNode, useEffect } from 'react';
import type { AnalystStatus, Domain, Relevance } from '../api';
import { useT } from '../i18n';

type IconName =
  | 'shield' | 'digest' | 'log' | 'sources' | 'runs' | 'play' | 'food' | 'animal' | 'plant' | 'globe' | 'link'
  | 'search' | 'download' | 'close' | 'check' | 'alert' | 'flag' | 'teams' | 'sun' | 'moon' | 'spark' | 'clock'
  | 'chevron' | 'menu' | 'refresh' | 'x' | 'inbox';

const PATHS: Record<IconName, ReactNode> = {
  shield: <><path d="M12 3l8 3v6c0 4.6-3.2 8.6-8 10-4.8-1.4-8-5.4-8-10V6z" /><path d="M9 12l2 2 4-4" /></>,
  digest: <><rect x="4" y="3" width="16" height="18" rx="2" /><path d="M8 8h8M8 12h8M8 16h5" /></>,
  log: <><path d="M4 6h16M4 12h16M4 18h10" /></>,
  sources: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 010 18M12 3a14 14 0 000 18" /></>,
  runs: <><path d="M4 12a8 8 0 0114-5.3M20 12a8 8 0 01-14 5.3" /><path d="M18 3v4h-4M6 21v-4h4" /></>,
  play: <path d="M7 5l12 7-12 7z" />,
  food: <><path d="M5 3v8a3 3 0 006 0V3M8 3v18" /><path d="M16 3c-1.7 1.5-2.5 3.8-2.5 6.5 0 2 1 3.5 2.5 3.5V21" /></>,
  animal: <><circle cx="6" cy="9" r="2" /><circle cx="10" cy="5" r="2" /><circle cx="14" cy="5" r="2" /><circle cx="18" cy="9" r="2" /><path d="M12 11c-3 0-6 4-6 7 0 2 2 3 6 3s6-1 6-3c0-3-3-7-6-7z" /></>,
  plant: <><path d="M12 21V11" /><path d="M12 11c0-4 3-7 8-7 0 5-3 8-8 7zM12 13c0-3-2.5-5.5-7-5.5 0 4 2.5 6 7 5.5z" /></>,
  globe: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z" /></>,
  link: <><path d="M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1" /><path d="M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1" /></>,
  search: <><circle cx="11" cy="11" r="7" /><path d="M20 20l-4-4" /></>,
  download: <><path d="M12 4v11M7 10l5 5 5-5M5 20h14" /></>,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  x: <path d="M6 6l12 12M18 6L6 18" />,
  check: <path d="M5 12l5 5 9-10" />,
  alert: <><path d="M12 3l10 18H2z" /><path d="M12 10v4M12 17.5v.5" /></>,
  flag: <><path d="M5 21V4M5 4h11l-2 4 2 4H5" /></>,
  teams: <><rect x="3" y="6" width="12" height="12" rx="2" /><path d="M7 10h4M9 10v5" /><circle cx="18.5" cy="8" r="2" /><path d="M16 12h5v4a2.5 2.5 0 01-5 0z" /></>,
  sun: <><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></>,
  moon: <path d="M20 14.5A8 8 0 019.5 4 8 8 0 1020 14.5z" />,
  spark: <path d="M12 3l1.8 5.4L19 10l-5.2 1.6L12 17l-1.8-5.4L5 10l5.2-1.6z" />,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  chevron: <path d="M9 6l6 6-6 6" />,
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  refresh: <><path d="M20 11a8 8 0 10-2.3 5.7" /><path d="M20 4v7h-7" /></>,
  inbox: <><path d="M4 13l2.5-8h11L20 13v6H4z" /><path d="M4 13h5l1 2h4l1-2h5" /></>,
};

export function Icon({ name, size = 18, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {PATHS[name]}
    </svg>
  );
}

export function RelevanceBadge({ level, compact = false }: { level: Relevance; compact?: boolean }) {
  const { t } = useT();
  const label = level === 'High' ? t.high : level === 'Medium' ? t.medium : t.low;
  return (
    <span className={`rel rel-${level.toLowerCase()}`}>
      <span className="rel-dot" />
      {!compact && label}
    </span>
  );
}

const DOMAIN_ICON: Record<Domain, IconName> = { Food: 'food', Animal: 'animal', Plant: 'plant' };

export function DomainTag({ domain }: { domain: Domain }) {
  const { t } = useT();
  return (
    <span className={`domain domain-${domain.toLowerCase()}`}>
      <Icon name={DOMAIN_ICON[domain] ?? 'globe'} size={14} />
      {t.domains[domain] ?? domain}
    </span>
  );
}

export function StatusTag({ status }: { status: AnalystStatus }) {
  const { t } = useT();
  const cls = { New: 'st-new', 'Follow-up': 'st-follow', 'False positive': 'st-fp', Closed: 'st-closed' }[status];
  return <span className={`status ${cls}`}>{t.statuses[status] ?? status}</span>;
}

export function Kpi({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: 'high' | 'medium' | 'low' | 'ok' | 'warn' }) {
  return (
    <div className={`kpi ${tone ? `kpi-${tone}` : ''}`}>
      <div className="kpi-label">{label}</div>
      <div className="kpi-value">{value}</div>
      {sub && <div className="kpi-sub">{sub}</div>}
    </div>
  );
}

export function Empty({ icon = 'check', title, sub, action }: { icon?: IconName; title: string; sub?: string; action?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-icon"><Icon name={icon} size={26} /></div>
      <div className="empty-title">{title}</div>
      {sub && <div className="empty-sub">{sub}</div>}
      {action}
    </div>
  );
}

export function Overlay({ open, onClose, children, kind = 'drawer', title, wide }: { open: boolean; onClose: () => void; children: ReactNode; kind?: 'drawer' | 'modal'; title?: ReactNode; wide?: boolean }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`${kind} ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true">
        <div className={`${kind}-head`}>
          <div className={`${kind}-title`}>{title}</div>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="close" /></button>
        </div>
        <div className={`${kind}-body`}>{children}</div>
      </div>
    </div>
  );
}

export function Spinner({ size = 16 }: { size?: number }) {
  return <span className="spinner" style={{ width: size, height: size }} />;
}

export function MethodTag({ method }: { method: string }) {
  const label: Record<string, string> = { json: 'API', rss: 'RSS', gdelt: 'GDELT', crawl: 'Crawl4AI', inbox: 'Inbox' };
  return <span className={`method method-${method}`}>{label[method] ?? method}</span>;
}
