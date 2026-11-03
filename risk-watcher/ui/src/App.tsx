import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { api, type LiveEvent, type Overview, type RiskEvent } from './api';
import { EventDrawer } from './components/EventDrawer';
import { LivePanel, emptyLive, reduceLive, StageStepper } from './components/LivePanel';
import { TeamsPreview } from './components/TeamsPreview';
import { Icon, Spinner } from './components/ui';
import { I18n, dicts, fmtDate, type Lang } from './i18n';
import { EventLog } from './pages/EventLog';
import { Runs } from './pages/Runs';
import { Sources } from './pages/Sources';
import { Today } from './pages/Today';

type Page = 'today' | 'log' | 'sources' | 'runs';
type Theme = 'light' | 'dark' | 'system';

function stored<T extends string>(key: string, fallback: T): T {
  try {
    return (localStorage.getItem(key) as T) || fallback;
  } catch {
    return fallback;
  }
}
function persist(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* private mode */
  }
}

function pageFromHash(): Page {
  const h = window.location.hash.replace('#/', '').split('?')[0];
  return (['today', 'log', 'sources', 'runs'] as Page[]).includes(h as Page) ? (h as Page) : 'today';
}

export default function App() {
  const [lang, setLang] = useState<Lang>(() => stored<Lang>('rw-lang', 'en'));
  const [theme, setTheme] = useState<Theme>(() => stored<Theme>('rw-theme', 'system'));
  const [page, setPage] = useState<Page>(pageFromHash);
  const [ov, setOv] = useState<Overview | null>(null);
  const [error, setError] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [teamsRun, setTeamsRun] = useState<string | null>(null);
  const [live, dispatch] = useReducer(reduceLive, undefined, emptyLive);
  const [liveOpen, setLiveOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const [version, setVersion] = useState(0);
  const t = dicts[lang];

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    document.title = `${t.appName} · ${t.appSub}`;
    persist('rw-lang', lang);
  }, [lang, t]);

  useEffect(() => {
    if (theme === 'system') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', theme);
    persist('rw-theme', theme);
  }, [theme]);

  useEffect(() => {
    const onHash = () => setPage(pageFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const refresh = useCallback(() => {
    api.overview().then((o) => { setOv(o); setError(''); }).catch((e) => setError(String(e.message ?? e)));
    setVersion((v) => v + 1);
  }, []);

  useEffect(refresh, [refresh]);

  // Live run progress (Server-Sent Events). Reconnects automatically.
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  useEffect(() => {
    const es = new EventSource('/api/runs/live');
    es.onmessage = (m) => {
      const ev = JSON.parse(m.data) as LiveEvent;
      dispatch(ev);
      if (ev.type === 'done') refreshRef.current();
    };
    return () => es.close();
  }, []);

  const go = (p: Page) => {
    window.location.hash = `#/${p}`;
    setNavOpen(false);
  };

  const startRun = async (publish: boolean) => {
    setMenuOpen(false);
    try {
      await api.startRun(publish);
      setLiveOpen(true);
    } catch (e) {
      setError(String((e as Error).message));
    }
  };

  const onChanged = (e: RiskEvent) => {
    setVersion((v) => v + 1);
    setOv((o) => {
      if (!o) return o;
      const patch = (list: RiskEvent[]) => list.map((x) => (x.event_id === e.event_id ? { ...x, ...e, links: x.links } : x));
      return { ...o, digest: { ...o.digest, high: patch(o.digest.high), medium: patch(o.digest.medium) } };
    });
  };

  const running = live.running || !!ov?.running;
  const titles: Record<Page, string> = { today: t.navToday, log: t.navLog, sources: t.navSources, runs: t.navRuns };
  const nav: { id: Page; icon: 'digest' | 'log' | 'sources' | 'runs'; badge?: number }[] = [
    { id: 'today', icon: 'digest', badge: ov?.digest.counts.High || undefined },
    { id: 'log', icon: 'log' },
    { id: 'sources', icon: 'sources', badge: ov?.sources.failing || undefined },
    { id: 'runs', icon: 'runs' },
  ];

  return (
    <I18n.Provider value={{ t, lang }}>
      <div className={`shell ${navOpen ? 'nav-open' : ''}`}>
        <aside className="sidebar">
          <div className="brand">
            <div className="brand-mark"><Icon name="shield" size={20} /></div>
            <div>
              <div className="brand-name">{t.appName}</div>
              <div className="brand-sub">{t.appSub}</div>
            </div>
          </div>
          <nav className="nav">
            {nav.map((n) => (
              <button key={n.id} className={`nav-item ${page === n.id ? 'active' : ''}`} onClick={() => go(n.id)}>
                <Icon name={n.icon} />
                <span>{titles[n.id]}</span>
                {n.badge ? <span className={`nav-badge ${n.id === 'sources' ? 'warn' : ''}`}>{n.badge}</span> : null}
              </button>
            ))}
          </nav>
          <div className="sidebar-foot">
            {ov && (
              <div className="engine">
                <div className="engine-row"><span className={`dot ${ov.llm === 'claude' ? 'dot-ok' : 'dot-never'}`} />{ov.llm === 'claude' ? `Claude · ${ov.model}` : t.rulesOnly}</div>
                <div className="engine-row"><span className="dot dot-ok" />Crawl4AI · Chromium</div>
                <div className="engine-row muted"><Icon name="clock" size={13} />{ov.schedule.enabled ? `${t.nextRun}: ${fmtDate(ov.schedule.next, lang, { weekday: 'short', hour: '2-digit', minute: '2-digit' })}` : t.scheduleOff}</div>
              </div>
            )}
            <div className="prefs">
              <button className="pref" onClick={() => setLang(lang === 'en' ? 'ar' : 'en')}>{t.langToggle}</button>
              <button className="pref" onClick={() => setTheme(theme === 'dark' ? 'light' : theme === 'light' ? 'system' : 'dark')} title={`${t.theme}: ${theme}`}>
                <Icon name={theme === 'dark' ? 'moon' : 'sun'} size={15} />{theme === 'system' ? 'Auto' : theme === 'dark' ? 'Dark' : 'Light'}
              </button>
            </div>
          </div>
        </aside>
        <div className="scrim" onClick={() => setNavOpen(false)} />

        <main className="main">
          <header className="topbar">
            <button className="icon-btn only-mobile" onClick={() => setNavOpen(true)} aria-label="Menu"><Icon name="menu" /></button>
            <div className="topbar-title">
              <h1>{titles[page]}</h1>
              <div className="muted small">{ov ? `${fmtDate(ov.now, lang, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })} · GST` : ''}</div>
            </div>
            <div className="topbar-actions">
              {running && (
                <button className="live-pill" onClick={() => setLiveOpen(true)}>
                  <span className="pulse" />{t.running}
                </button>
              )}
              {!running && live.result && (
                <button className="icon-btn" onClick={() => setLiveOpen(true)} title={t.liveRun}><Icon name="runs" /></button>
              )}
              <button className="icon-btn" onClick={refresh} title="Refresh"><Icon name="refresh" /></button>
              <div className="split">
                <button className="btn btn-primary" onClick={() => startRun(true)} disabled={running}>
                  {running ? <Spinner /> : <Icon name="play" size={15} />}{t.runNow}
                </button>
                <button className="btn btn-primary split-caret" onClick={() => setMenuOpen((m) => !m)} disabled={running} aria-label="More run options">
                  <Icon name="chevron" size={14} className="chev down" />
                </button>
                {menuOpen && (
                  <div className="menu" onMouseLeave={() => setMenuOpen(false)}>
                    <button onClick={() => startRun(false)}><Icon name="play" size={14} />{t.dryRun}</button>
                  </div>
                )}
              </div>
            </div>
          </header>

          {running && !liveOpen && (
            <div className="live-strip" onClick={() => setLiveOpen(true)}>
              <StageStepper live={live} />
            </div>
          )}

          {error && <div className="notice notice-error page-notice">{error}</div>}
          {!ov && !error && <div className="center-pad"><Spinner size={26} /></div>}
          {ov && page === 'today' && <Today ov={ov} onOpen={setOpenId} onRun={() => startRun(true)} onTeams={() => setTeamsRun(ov.digest.run?.run_id ?? null)} running={running} />}
          {ov && page === 'log' && <EventLog onOpen={setOpenId} version={version} />}
          {ov && page === 'sources' && <Sources version={version} />}
          {ov && page === 'runs' && <Runs version={version} onTeams={setTeamsRun} />}
        </main>
      </div>

      <EventDrawer id={openId} onClose={() => setOpenId(null)} onChanged={onChanged} />
      <TeamsPreview runId={teamsRun} open={!!teamsRun} onClose={() => setTeamsRun(null)} canPost={!!ov?.outputs.teams} />
      <LivePanel live={live} open={liveOpen} onClose={() => setLiveOpen(false)} />
    </I18n.Provider>
  );
}
