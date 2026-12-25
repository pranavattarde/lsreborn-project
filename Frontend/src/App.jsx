// File: frontend/src/App.jsx
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { ArrowLeft, ArrowUp, Loader2 } from 'lucide-react';
import { motion as Motion, MotionConfig, useScroll, useReducedMotion } from 'framer-motion';
import { currentUser, finishDiscordLogin, hasSession, pendingLogin, signOut, startDiscordLogin } from './auth';
import { canOpenPD, canReviewDepartments, canReviewPD } from './pd/access';

// Import Components
import Header from './components/Header';
import Modal from './components/Modal';
import AnimatedButton from './components/AnimatedButton';
import Card from './components/Card';
import Footer from './components/Footer';

// Import Pages
import HomePage from './pages/HomePage';
import QueuePage from './pages/QueuePage';
import ApplicationPage from './pages/ApplicationPage';
import RulesPage from './pages/RulesPage';
import NewsPage from './pages/NewsPage';
import StaffDashboard from './pages/staff/StaffDashboard';
import QuizPage from './pages/QuizPage';
import DepartmentApp from './pages/DepartmentApps';
import JobManagement from './pages/staff/JobManagement';
import StorePage from './pages/StorePage';
import LifeAtLSR from './pages/LifeAtLSR';
const PDPortal = React.lazy(() => import('./pd/PDPortal.jsx'));

const titles = {
  home: 'Home', apply: 'Applications', rules: 'Rulebook', 'life-at-lsr': 'Life at LSR',
  news: 'News', queue: 'Queue', store: 'Store', dashboard: 'Staff dashboard',
  'job-dashboard': 'Department reviews', quiz: 'Whitelist quiz', 'apply-pd': 'Police department',
  'apply-ems': 'Emergency medical services', 'apply-staff': 'Staff application', pd: 'PD portal'
};
const pages = new Set(Object.keys(titles));
const forms = new Set(['quiz', 'apply-pd', 'apply-ems', 'apply-staff']);
const staff = new Set(['dashboard', 'job-dashboard']);
const privatePages = new Set(['apply', 'queue', 'pd', ...forms, ...staff]);

function pageFromLocation() {
  const path = window.location.pathname.replace(/^\/|\/$/g, '');
  return pages.has(path) ? path : 'home';
}

// --- ERROR BOUNDARY ---
class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error, errorInfo) {
    if (import.meta.env.DEV) console.error("Uncaught error:", error, errorInfo);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-gray-950 text-white p-8">
          <div className="max-w-2xl w-full bg-gray-900 border border-red-500/30 rounded-xl p-8 shadow-2xl">
            <h1 className="text-3xl font-bold text-red-500 mb-4">Something went wrong.</h1>
            <p className="text-gray-300 mb-6">The application encountered a critical error and could not render.</p>
            <button
              onClick={() => window.location.reload()}
              className="px-6 py-3 bg-red-600 hover:bg-red-700 text-white rounded-lg font-bold transition-colors"
            >
              Reload Application
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

// --- LOGIN MODAL ---
const LoginModal = ({ isOpen, onClose, destination }) => {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const login = async () => {
    setBusy(true);
    setError('');
    try {
      await startDiscordLogin(destination);
    } catch {
      setError('Open the secure website and enable session storage to log in.');
      setBusy(false);
    }
  };
  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Login Required">
      <div className="space-y-4">
        <p className="text-gray-300 text-sm text-center">To access the city services, you need to verify your identity.</p>
        <button type="button" disabled={busy} onClick={login} className="w-full flex items-center justify-center space-x-3 text-left p-4 bg-[#5865F2] hover:bg-[#4752C4] rounded-lg transition-all duration-300 shadow-lg shadow-blue-900/20 group">
          <svg className="w-6 h-6 text-white fill-current" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path d="M20.317 4.36981C18.699 3.50425 16.903 2.83421 15.01 2.33753C14.751 2.68808 14.492 3.03862 14.25 3.375C12.486 2.89885 10.739 2.89885 8.975 3.375C8.733 3.03862 8.474 2.68808 8.215 2.33753C6.322 2.83421 4.526 3.50425 2.909 4.36981C0.933 7.46497 0.25 10.824 0.963 14.048C2.583 15.436 4.483 16.374 6.516 16.968C6.776 16.6174 7.02 16.253 7.246 15.875C6.565 15.5893 5.921 15.2257 5.33 14.7874C5.52 14.6869 5.709 14.5725 5.882 14.4444C9.258 16.6111 14.021 16.6111 17.381 14.4444C17.554 14.5725 17.743 14.6869 17.933 14.7874C17.342 15.2257 16.698 15.5893 16.017 15.875C16.243 16.253 16.487 16.6174 16.747 16.968C18.78 16.374 20.68 15.436 22.3 14.048C23.142 10.226 22.112 6.91912 20.317 4.36981ZM7.422 12.1875C6.533 12.1875 5.806 11.4225 5.806 10.4625C5.806 9.5025 6.533 8.7375 7.422 8.7375C8.311 8.7375 9.038 9.5025 9.038 10.4625C9.038 11.4225 8.311 12.1875 7.422 12.1875ZM15.818 12.1875C14.929 12.1875 14.202 11.4225 14.202 10.4625C14.202 9.5025 14.929 8.7375 15.818 8.7375C16.707 8.7375 17.434 9.5025 17.434 10.4625C17.434 11.4225 16.707 12.1875 15.818 12.1875Z" /></svg>
          <span className="font-bold text-white group-hover:text-gray-100">{busy ? 'Opening Discord…' : 'Login with Discord'}</span>
        </button>
        {error && <p role="alert" className="text-red-300">{error}</p>}
      </div>
    </Modal>
  );
}

// --- MAIN APP COMPONENT ---
export default function App() {
  const [page, updatePage] = useState(pageFromLocation);
  const [loginPage, setLoginPage] = useState(null);
  const { scrollYProgress } = useScroll();
  const reducedMotion = useReducedMotion();
  const [notice, setNotice] = useState('');
  const [authError, setAuthError] = useState('');
  const [retrying, setRetrying] = useState(false);
  const authAttempt = useRef(0);
  const [user, setUser] = useState(null);
  const [authLoading, setAuthLoading] = useState(true);

  const setPage = useCallback((destination, { replace = false } = {}) => {
    if (!pages.has(destination)) return;
    const path = destination === 'home' ? '/' : `/${destination}`;
    if (window.location.pathname !== path) {
      if (replace) window.history.replaceState({}, '', path);
      else window.history.pushState({}, '', path);
    }
    window.scrollTo({ top: 0, behavior: "instant" });
    updatePage(destination);
  }, []);

  useEffect(() => {
    const onBack = () => {
      updatePage(pageFromLocation());
      setLoginPage(null);
    };
    window.addEventListener('popstate', onBack);
    return () => window.removeEventListener('popstate', onBack);
  }, []);

  useEffect(() => {
    document.title = page === 'home' ? 'LSReborn' : titles[page] + ' · LSReborn';
    document.getElementById('current-view')?.focus({ preventScroll: true });
  }, [page]);

  const checkAuthStatus = useCallback(async (initial = false, destination) => {
    const attempt = ++authAttempt.current;
    try {
      const result = initial || pendingLogin() ? await finishDiscordLogin() : {};
      if (attempt !== authAttempt.current) return false;
      if (result.page) {
        setPage(result.page);
        if (result.page === 'pd' && result.hash?.startsWith('#')) {
          window.history.replaceState({}, '', '/pd' + result.hash);
        }
      }
      const hadSession = hasSession();
      const target = result.page || destination || (initial && pageFromLocation());
      const profile = await currentUser({ refreshRoles: target === 'pd' || staff.has(target) });
      if (attempt !== authAttempt.current) return false;
      setUser(profile);
      setAuthError('');
      setNotice(result.notice || (hadSession && !profile ? 'Session expired. Please log in again.' : ''));
      return !!profile;
    } catch (err) {
      if (attempt === authAttempt.current) {
        setNotice('');
        setAuthError(err.auth ? err.message : 'The sign-in service did not respond. Please retry.');
      }
      return false;
    } finally {
      if (attempt === authAttempt.current) {
        setAuthLoading(false);
        setRetrying(false);
      }
    }
  }, [setPage]);

  useEffect(() => {
    checkAuthStatus(true);
    return () => { authAttempt.current += 1; };
  }, [checkAuthStatus]);

  // Refresh Discord roles when members return to the portal. Recheck
  // periodically during reviews to close revoked private detail dialogs.
  useEffect(() => {
    const reviewing = ['dashboard', 'job-dashboard', 'pd'].includes(page);
    if (!user?.id || (!reviewing && page !== 'apply')) return;
    const verify = () => {
      if (document.visibilityState === 'visible') checkAuthStatus();
    };
    const timer = reviewing ? setInterval(verify, 60_000) : null;
    document.addEventListener('visibilitychange', verify);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', verify);
    };
  }, [page, user?.id, checkAuthStatus]);

  const handleLogout = () => {
    authAttempt.current += 1;
    setNotice('');
    setAuthError('');
    setRetrying(false);
    signOut().catch(() => setNotice('Signed out of this tab. The server could not confirm session revocation.'));
    setUser(null);
    setPage('home');
  };

  const navigate = async destination => {
    if (!privatePages.has(destination)) return setPage(destination);
    if (hasSession() || pendingLogin()) {
      if (await checkAuthStatus(false, destination)) return setPage(destination);
      if (hasSession() || pendingLogin()) return;
    }
    setLoginPage(destination);
  };

  const canReview = user && (user.isStaff || canReviewDepartments(user));
  const policePortal = page === 'pd' && canOpenPD(user);
  const restoring = privatePages.has(page) && !user && authError;
  function retrySignIn() {
    if (retrying) return;
    setRetrying(true);
    checkAuthStatus(false, page);
  }
  const ownNavigation = page === 'home' || policePortal;
  const isForm = forms.has(page);
  const renderCurrentPage = () => {
    if (user && !user.inGuild && privatePages.has(page)) {
      return (
        <div className="py-20 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 mt-20">
          <Card className="text-center max-w-lg mx-auto">
            <h2 className="text-2xl font-bold text-cyan-400 mb-4">Join Our Discord Server</h2>
            <p className="text-gray-300 mb-6">To access this and other features, you need to be a member of our Discord server. Click the button below to join!</p>
            <a href={import.meta.env.VITE_DISCORD_INVITE || 'https://discord.gg/5C8xvCC66x'} target="_blank" rel="noopener noreferrer" className="apply-btn inline-flex">
              Join Discord
            </a>
            <button className="block mx-auto mt-4 text-cyan-300" onClick={() => checkAuthStatus()}>Recheck membership</button>
          </Card>
        </div>
      );
    }

    // Refreshes can normalize old role aliases without changing privileges.
    // Keep an open application mounted unless the effective access changes.
    const permissionKey = [user?.id, !!user?.isStaff, !!user?.isAdmin, !!user?.isEMSLead, !!user?.isPDManagement,
      canOpenPD(user), canReviewPD(user)].join('/');
    const pageMap = {
      home: <HomePage user={user} navigate={navigate} canReview={canReview}
        login={() => setLoginPage('home')} logout={handleLogout} />,
      apply: <ApplicationPage user={user} setPage={setPage} />,
      quiz: <QuizPage user={user} setPage={setPage} />,
      'apply-pd': <DepartmentApp type="pd" user={user} />,
      'apply-ems': <DepartmentApp type="ems" user={user} />,
      'apply-staff': <DepartmentApp type="staff" user={user} />,
      rules: <RulesPage />,
      news: <NewsPage />,
      store: <StorePage />,
      'life-at-lsr': <LifeAtLSR user={user} />,
      queue: <QueuePage user={user} setPage={setPage} />,
      dashboard: <StaffDashboard key={permissionKey} user={user} setPage={setPage} onLogout={handleLogout} />,
      'job-dashboard': <JobManagement key={permissionKey} user={user} />,
      pd: <React.Suspense fallback={<div className="py-32 text-center" role="status">Opening PD portal…</div>}>
        <PDPortal key={permissionKey} user={user} setPage={navigate} onLogout={handleLogout} />
      </React.Suspense>
    };

    if (restoring) {
      return (
        <div className="py-20 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 mt-20">
          <Card className="text-center max-w-lg mx-auto">
            <h2 className="text-2xl font-bold text-cyan-400 mb-4">Session check interrupted</h2>
            <p role="alert" className="text-gray-300 mb-6">{authError}</p>
            <button type="button" disabled={retrying} onClick={retrySignIn} className="apply-btn inline-flex disabled:opacity-50">
              {retrying ? 'Checking session…' : 'Retry session check'}
            </button>
            <button type="button" disabled={retrying} onClick={() => setLoginPage(page)} className="block mx-auto mt-4 text-cyan-300">
              Sign in with Discord
            </button>
          </Card>
        </div>
      );
    }
    if (privatePages.has(page) && !user) {
      return (
        <div className="py-20 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 mt-20">
          <Card className="text-center max-w-lg mx-auto">
            <h2 className="text-2xl font-bold text-cyan-400 mb-4">Access Denied</h2>
            <p className="text-gray-300 mb-6">You must be logged in to access this page.</p>
            <AnimatedButton onClick={() => navigate(page)} className="bg-cyan-500">Login</AnimatedButton>
          </Card>
        </div>
      );
    }

    if ((page === 'pd' && !policePortal) || (page === 'dashboard' && !canReview) ||
        (page === 'job-dashboard' && !canReviewDepartments(user))) {
      return (
        <div className="py-20 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 mt-20">
          <Card className="text-center max-w-lg mx-auto">
            <h2 className="text-2xl font-bold text-red-500 mb-4">Restricted Access</h2>
            <p className="text-gray-300 mb-6">{page === 'pd' ? 'Sign in with a Discord account that has a police department role.' : 'You do not have the required permissions to view the Staff Dashboard.'}</p>
            <button type="button" disabled={retrying} onClick={retrySignIn} className="block mx-auto mb-4 text-cyan-300">
              {retrying ? 'Checking roles…' : 'Recheck Discord roles'}
            </button>
            <AnimatedButton onClick={() => setPage('home')} className="bg-gray-700">Return Home</AnimatedButton>
          </Card>
        </div>
      );
    }
    if (isForm) {
      return (
        <ApplicationPage key={page} user={user} setPage={setPage} directPage={page}>
          {pageMap[page]}
        </ApplicationPage>
      );
    }
    return pageMap[page];
  };

  if (authLoading) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center" role="status">
        <Loader2 className="w-12 h-12 text-cyan-400 animate-spin mb-4" />
        <p className="text-gray-400 text-lg">Loading LSReborn...</p>
      </div>
    );
  }

  return (
    <ErrorBoundary>
      <MotionConfig reducedMotion="user">
        <div className={'night-page route-' + page}>
          {!ownNavigation && <><Motion.div className="read-progress" style={{ scaleX: scrollYProgress }} />
          <Header key={'header-' + page} page={page} active={isForm ? 'apply' : page} titles={titles}
            user={user} canReview={canReview} navigate={navigate}
            login={() => setLoginPage(page)} logout={handleLogout} /></>}
          <LoginModal isOpen={!!loginPage} destination={loginPage} onClose={() => setLoginPage(null)} />
          {!restoring && (notice || authError) && (
            <div role="status" className="fixed top-28 left-1/2 -translate-x-1/2 z-50 w-max max-w-[90vw] px-4 py-3 bg-gray-900 text-white border border-cyan-500/30 rounded-xl">
              {authError || notice}
              {authError && <button disabled={retrying} onClick={retrySignIn} className="ml-3 text-cyan-300">{retrying ? 'Checking…' : 'Retry'}</button>}
              <button onClick={() => { setNotice(''); setAuthError(''); }} aria-label="Dismiss" className="ml-3 text-gray-300">×</button>
            </div>
          )}
          <div id="current-view" tabIndex={-1} key={page} className={page === 'home' || policePortal ? '' :
            'inner-view ' + (isForm ? 'form-view ' : '') + (staff.has(page) ? 'staff-view' : '')}>
            {isForm && <a className="crumb" href="/apply" onClick={event => {
              if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
              event.preventDefault();
              setPage('apply');
            }}><ArrowLeft size={16} />Application Center</a>}
            {renderCurrentPage()}
          </div>
          {!ownNavigation && <><Footer setPage={navigate} />
          <div className="back-top">
            <button onClick={() => window.scrollTo({ top: 0, behavior: reducedMotion ? 'instant' : 'smooth' })}>
              Back to top <ArrowUp size={14} />
            </button>
          </div></>}
        </div>
      </MotionConfig>
    </ErrorBoundary>
  );
}
