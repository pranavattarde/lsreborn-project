import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Activity, ArrowLeft, ArrowUpRight, LockKeyhole, LogOut, Monitor, ShieldCheck, Users } from 'lucide-react';
import { startDiscordLogin } from '../auth';
import { PDContext, useResource } from './api';
import { departmentAccess } from './access';
import Operations from './Operations';
import { Empty, Problem, Status } from './shared';
import MDT from './MDT';
import Roster from './Roster';
import Management from './Management';
import './pd.css';

const pages = [
  { id: 'mdt', title: 'MDT', icon: Monitor, view: MDT },
  { id: 'roster', title: 'Roster', icon: Users, view: Roster },
  { id: 'management', title: 'Management', icon: ShieldCheck, view: Management },
  { id: 'operations', title: 'Operations', icon: Activity, view: Operations }
];

function pageFromHash() {
  return pages.find(item => '#' + item.id === window.location.hash.split('?')[0]) || pages[0];
}

function Workspace({ user, children }) {
  const ctx = useContext(PDContext);
  const { data, loading, error, refresh } = useResource('/workspace');
  if (loading) return <Status label="Opening police workspace" />;
  if (error) return <Problem error={error} retry={refresh} />;
  const access = departmentAccess(user, data.access);
  const gameReader = data.workspace === 'live' && (data.access != null || import.meta.env.VITE_PD_GAME_READER === 'true');
  return <PDContext.Provider value={{ ...ctx, workspace: data.workspace, gameReader, access }}>
    {access.rankUnavailable && <Problem error={{ message: 'FiveM rank verification is delayed. Assignments are paused.' }}
      action="Retry rank check" retry={() => { ctx.setMdtIssue(''); refresh(); }} />}
    {data.workspace === 'website' && <p className="pd-mode"><i />Website testing <span>PD changes stay here. FiveM, Discord and Google Sheets are disconnected.</span></p>}
    {data.workspace === 'department' && <p className="pd-mode"><i />Live department <span>Interview results and dismissals queue public Discord notices. FiveM sync is off.</span></p>}
    {children(access)}
  </PDContext.Provider>;
}

function Masthead() {
  const mark = useRef(null);
  function tilt(event) {
    if (event.pointerType !== 'mouse' || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - bounds.left) / bounds.width - .5;
    const y = (event.clientY - bounds.top) / bounds.height - .5;
    mark.current.style.transform = 'perspective(800px) rotateY(' + x * 22 + 'deg) rotateX(' + -y * 18 + 'deg)';
  }
  return <div className="pd-mast" onPointerMove={tilt} onPointerLeave={() => { mark.current.style.transform = ''; }}>
    <div>
      <p className="pd-eyebrow"><i />Los Santos</p>
      <h1>Police <em>Department.</em></h1>
    </div>
    <div className="pd-insignia" ref={mark} aria-hidden>
      <svg viewBox="0 0 240 240">
        <circle cx="120" cy="120" r="115" strokeDasharray=".55 4.9" strokeWidth="6" />
        <circle cx="120" cy="120" r="108" strokeDasharray="135 12 80 112" />
        <circle cx="120" cy="120" r="100" strokeWidth=".6" strokeDasharray="220 6 32 6 356 8.32" />
      </svg>
      <span><img src="/wolf.png" alt="" fetchPriority="high" /></span>
    </div>
  </div>;
}

function LostAccess({ home }) {
  const [error, setError] = useState(false);
  return <Empty icon={LockKeyhole} title="PD access needs verification">
    <p>Please sign in with a Discord account that holds a police department role.</p>
    {error && <p role="alert">Sign-in could not start. Allow session storage and try again.</p>}
    <div className="pd-actions">
      <button className="pd-btn" onClick={() => startDiscordLogin('pd').catch(() => setError(true))}>Sign in with Discord</button>
      <button className="pd-link" onClick={home}>Return to LSReborn</button>
    </div>
  </Empty>;
}

export default function PDPortal({ user, setPage, onLogout }) {
  const [page, setActive] = useState(pageFromHash);
  const [denied, setDenied] = useState(false);
  const [mdtIssue, setMdtIssue] = useState('');
  const revoke = useCallback(() => setDenied(true), []);
  const nav = useRef(null);
  const home = () => setPage('home');
  useEffect(() => {
    const change = () => setActive(pageFromHash());
    window.addEventListener('hashchange', change);
    return () => window.removeEventListener('hashchange', change);
  }, []);
  function visit(id) {
    const next = pages.find(p => p.id === id.split('?')[0]);
    if (!next || next === page) return;
    window.history.pushState({}, '', '#' + id);
    setActive(next);
    if (nav.current?.getBoundingClientRect().top <= 1) {
      nav.current.parentElement.scrollIntoView({ behavior: 'instant' });
    }
  }
  function workspace(access) {
    const allowed = pages.filter(item => {
      if (item.id === 'operations') return access.management;
      if (item.id === 'management') return access.canManage;
      return true;
    });
    const active = allowed.includes(page) ? page : pages[1];
    const View = active.view;
    return <>
      <nav className="pd-nav" ref={nav} aria-label="Police department">
        {allowed.map(({ id, icon: Icon, title }) => <a key={id} href={'#' + id}
          onClick={event => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            visit(id);
          }}
          aria-current={id === active.id ? 'page' : undefined}>
          <Icon size={18} aria-hidden />{title}
        </a>)}
        {access.canReviewApplications && <button className="pd-link pd-reviews" onClick={() => setPage('job-dashboard')}>
          Applications <ArrowUpRight size={15} />
        </button>}
      </nav>
      <main className="pd-section" key={active.id}>
        {active !== page && <p role="status" className="pd-caption">Your role can’t open this page. Showing the roster instead.</p>}
        {active.id === 'mdt' && mdtIssue ? <Empty icon={LockKeyhole} title="MDT access unavailable">
          <p>{mdtIssue}</p>
          <p>Ask PD management to check your Discord username on the roster and your in-game rank. Then retry the MDT.</p>
          <button type="button" className="pd-btn" onClick={() => setMdtIssue('')}>Retry MDT</button>
        </Empty> : <View />}
      </main>
    </>;
  }
  return <PDContext.Provider value={{ revoke, setPage, visit, actorId: user.id, setMdtIssue }}>
    <div className="pd-ui pd-shell">
      <div className="pd-width">
        <header className="pd-head">
          <button type="button" className="pd-brand" aria-label="LSReborn home" onClick={home}>
            <span>LS</span>REBORN
          </button>
          {!denied && <div className="pd-user">
            <ShieldCheck size={18} aria-hidden /><span>{user.username}</span>
            <button type="button" onClick={onLogout} aria-label="Sign out" title="Sign out"><LogOut size={17} /></button>
          </div>}
        </header>
        {denied ? <LostAccess home={home} /> : <>
          <Masthead />
          <div className="pd-workspace">
            <Workspace user={user}>{workspace}</Workspace>
          </div>
        </>}
        <footer className="pd-bottom">
          <button className="pd-link" onClick={home}><ArrowLeft size={16} />Back to LSReborn</button>
          <span className="pd-eyebrow">To Protect &amp; Serve</span>
        </footer>
      </div>
    </div>
  </PDContext.Provider>;
}
