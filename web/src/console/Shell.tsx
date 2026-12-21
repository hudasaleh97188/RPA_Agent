import { useEffect, useState } from 'react';
import { api, getUserId, setUserId, type Me } from './api';
import { Approvals, ApprovalReview } from './pages/Approvals';
import { Audit } from './pages/Audit';
import { Draft } from './pages/Draft';
import { NewRpa } from './pages/NewRpa';
import { Overview } from './pages/Overview';
import { Platform } from './pages/Platform';
import { RpaDetail } from './pages/RpaDetail';
import { RunDetail } from './pages/RunDetail';
import './console.css';

const useHash = () => {
  const [h, setH] = useState(location.hash || '#/');
  useEffect(() => { const f = () => setH(location.hash || '#/'); addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, []);
  return h.replace(/^#/, '');
};

export default function Shell() {
  const path = useHash();
  const [users, setUsers] = useState<{ id: number; name: string; role: string }[]>([]);
  const [me, setMe] = useState<Me | null>(null);
  const [waiting, setWaiting] = useState(0);
  const [fatal, setFatal] = useState('');

  useEffect(() => {
    api<typeof users>('/users').then((u) => {
      setUsers(u);
      if (!u.some((x) => String(x.id) === getUserId())) setUserId(u[0].id);
      return api<Me>('/me').then(setMe);
    }).catch((e: Error) => setFatal(e.message));
  }, []);
  useEffect(() => { if (me) api<unknown[]>('/approvals').then((a) => setWaiting(a.length)).catch(() => {}); }, [me, path]);

  const switchUser = (id: number) => { setUserId(id); location.reload(); };
  const seg = path.split('/').filter(Boolean);
  const nav: [string, string, string][] = [['Overview', '#/', 'overview'], ['New RPA', '#/new', 'new'], ['Approvals', '#/approvals', 'approvals'], ['Audit', '#/audit', 'audit'], ['Platform', '#/platform', 'platform']];
  const current = ['rpa', 'run', 'draft'].includes(seg[0]) || !seg[0] ? 'overview' : seg[0];

  let page = <p>Page not found.</p>;
  if (me) {
    if (!seg[0]) page = <Overview />;
    else if (seg[0] === 'rpa') page = <RpaDetail id={Number(seg[1])} me={me} key={path} />;
    else if (seg[0] === 'run') page = <RunDetail id={Number(seg[1])} key={path} />;
    else if (seg[0] === 'approvals') page = seg[1] ? <ApprovalReview id={Number(seg[1])} key={path} /> : <Approvals />;
    else if (seg[0] === 'audit') page = <Audit />;
    else if (seg[0] === 'platform') page = <Platform />;
    else if (seg[0] === 'new') page = <NewRpa />;
    else if (seg[0] === 'draft') page = seg[2] === 'edit' ? <NewRpa versionId={Number(seg[1])} key={path} /> : <Draft id={Number(seg[1])} me={me} key={path} />;
  }

  return (
    <div className="c">
      <nav className="c-nav" aria-label="Main">
        <a className="c-brand" href="#/">
          <svg width="26" height="26" viewBox="0 0 26 26" fill="none" stroke="#9FD8C4" strokeWidth="2" strokeLinecap="square" aria-hidden="true"><path d="M5 13a8 8 0 0 1 14-5.3" /><path d="M19.5 3v5h-5" /><path d="M21 13a8 8 0 0 1-14 5.3" /><path d="M6.5 23v-5h5" /></svg>
          <span>RPA Agent<small>Operations console</small></span>
        </a>
        <div>
          {nav.map(([label, href, key]) => (
            <a key={key} href={href} className={`item${current === key ? ' on' : ''}`} aria-current={current === key ? 'page' : undefined}>
              {label}{key === 'approvals' && waiting > 0 && <span className="badge">{waiting}</span>}
            </a>
          ))}
          <a className="item" href="/playground.html">Playground</a>
        </div>
        <div className="c-who">
          <label htmlFor="as">Signed in as (development only)</label>
          <select id="as" value={me?.id ?? ''} onChange={(e) => switchUser(Number(e.target.value))}>
            {users.map((u) => <option key={u.id} value={u.id}>{u.name} · {u.role}</option>)}
          </select>
        </div>
      </nav>
      <main className="c-main">{fatal ? <div className="err" role="alert">{fatal}</div> : page}</main>
    </div>
  );
}
