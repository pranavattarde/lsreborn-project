import { useEffect, useRef, useState } from 'react';
import { ChevronRight, LogIn, LogOut, Menu, User, X } from 'lucide-react';
import { canOpenPD, canReviewDepartments } from '../pd/access';

const navigation = ['home', 'apply', 'rules', 'life-at-lsr', 'news', 'queue', 'store'];

export default function Header({ page, active, titles, user, canReview, navigate, login, logout }) {
  const [menu, setMenu] = useState(false);
  const toggle = useRef(null);
  const home = page === 'home';
  const jobs = canReviewDepartments(user);
  const police = canOpenPD(user);
  const role = !user ? 'Signed out' : !user.inGuild ? 'Outside Discord server' :
    user.isAdmin ? 'Administrator' : user.isStaff ? 'Staff' : user.isPDManagement ? 'PD management' :
      user.isPDHR ? 'PD human resources' : police ? 'Police officer' : jobs ? 'Department lead' :
      user.isWhitelisted ? 'Whitelisted' : 'Member';

  useEffect(() => {
    if (!menu) return;
    const close = event => {
      if (event.key === 'Escape') {
        setMenu(false);
        toggle.current?.focus();
      }
    };
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [menu]);

  const visit = key => event => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    setMenu(false);
    if (menu) toggle.current?.focus();
    navigate(key);
  };
  const link = key => (
    <a key={key} href={key === 'home' ? '/' : '/' + key} onClick={visit(key)}
      aria-current={key === active ? 'page' : undefined}>
      {titles[key]}<ChevronRight size={15} />
    </a>
  );
  return <>
    {menu && <button aria-label="Dismiss menu" tabIndex={-1} className="nav-scrim" onClick={() => setMenu(false)} />}
    <header className={'night-header ' + (home ? 'on-home ' : '') + (menu ? 'menu-open' : '')}
      onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setMenu(false); }}>
      <a href="/" aria-label="LSReborn home" className="lsr-mark" onClick={visit('home')}><b>LS</b>REBORN</a>
      <nav aria-label="Primary">{navigation.slice(0, home ? 4 : 7).map(link)}</nav>
      <button className="menu-toggle" aria-expanded={menu} aria-controls="site-menu" onClick={() => setMenu(!menu)} ref={toggle}>
        Menu {menu ? <X size={18} /> : <Menu size={19} />}
      </button>
      {menu && <div className="night-menu" id="site-menu">
        <div className="account-id">
          <i>{user?.avatar ? <img src={'https://cdn.discordapp.com/avatars/' + user.id + '/' + user.avatar + '.png'} alt="" /> : <User size={18} />}</i>
          <div><b>{user?.username || 'Guest'}</b><small>{role}</small></div>
        </div>
        <div className="menu-pages">{navigation.map(link)}{canReview && link('dashboard')}</div>
        {(jobs || police) && <div className="extra-links">{police && link('pd')}{jobs && link('job-dashboard')}</div>}
        <div className="menu-settings">
          <button onClick={() => {
            setMenu(false);
            toggle.current?.focus();
            if (user) logout();
            else login();
          }}>
            {user ? <><LogOut size={16} />Logout</> : <><LogIn size={16} />Login</>}
          </button>
        </div>
      </div>}
    </header>
  </>;
}
