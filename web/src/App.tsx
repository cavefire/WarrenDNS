import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import {
  Activity,
  ArrowRightLeft,
  ArrowUpCircle,
  Ban,
  Boxes,
  ChevronRight,
  DatabaseBackup,
  FileClock,
  Globe,
  KeyRound,
  LayoutDashboard,
  Lock,
  ListChecks,
  LogOut,
  Menu,
  Network,
  Search,
  Server,
  Settings as SettingsIcon,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import { api, nodeOutdated, setUnauthorizedHandler, type Caller, type NodesResponse, type SetupInfo, type UpdateInfo } from './api';
import { Loading, SessionContext, useLoad } from './components/ui';
import Login from './pages/Login';
import TlsPage from './pages/Tls';
import Dashboard from './pages/Dashboard';
import Zones from './pages/Zones';
import ZoneDetail from './pages/ZoneDetail';
import Forwarders from './pages/Forwarders';
import Upstreams from './pages/Upstreams';
import Blocklists from './pages/Blocklists';
import Rules from './pages/Rules';
import ClientRules from './pages/ClientRules';
import QueryLog from './pages/QueryLog';
import Lookup from './pages/Lookup';
import Nodes from './pages/Nodes';
import JoinApprove from './pages/JoinApprove';
import Setup from './pages/Setup';
import SettingsPage from './pages/Settings';
import Access from './pages/Access';
import Audit from './pages/Audit';
import Backup from './pages/Backup';

export const brandClass = 'flex items-center gap-2.5 text-base font-bold text-fg hover:no-underline';

export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox='0 0 32 32' aria-hidden>
      <rect width='32' height='32' rx='7' fill='#f6821f' />
      <path d='M5 9.5H12.5M19.5 9.5H27M16 9.5V17M16 17L9.5 23M16 17L22.5 23' fill='none' stroke='#fff' strokeWidth='2.6' strokeLinecap='round' />
      <circle cx='16' cy='17' r='2.8' fill='#fff' />
      <circle cx='9.5' cy='23.5' r='2.8' fill='#fff' />
      <circle cx='22.5' cy='23.5' r='2.8' fill='#fff' />
    </svg>
  );
}

function NavItem({ to, icon, children, end }: { to: string; icon: ReactNode; children: ReactNode; end?: boolean }) {
  return (
    <NavLink
      to={to}
      end={end}
      className={({ isActive }) =>
        `flex items-center gap-2.5 rounded-md px-2.5 py-2 font-medium hover:no-underline [&>svg]:size-4.25 [&>svg]:flex-none ${isActive ? 'bg-primary-soft text-primary' : 'text-fg hover:bg-surface-2 [&>svg]:text-muted'}`
      }
    >
      {icon}
      {children}
    </NavLink>
  );
}

const NAV: { title: string; items: { to: string; label: string; icon: ReactNode }[] }[] = [
  { title: '', items: [{ to: '/', label: 'Overview', icon: <LayoutDashboard /> }] },
  {
    title: 'DNS',
    items: [
      { to: '/zones', label: 'Zones & records', icon: <Globe /> },
      { to: '/forwarders', label: 'Conditional forwarding', icon: <ArrowRightLeft /> },
      { to: '/upstreams', label: 'Upstream resolvers', icon: <Network /> },
    ],
  },
  {
    title: 'Filtering',
    items: [
      { to: '/blocklists', label: 'Blocklists', icon: <ShieldCheck /> },
      { to: '/rules', label: 'Allow & block rules', icon: <ListChecks /> },
      { to: '/clients', label: 'Client rules', icon: <Boxes /> },
    ],
  },
  {
    title: 'Analytics',
    items: [
      { to: '/querylog', label: 'Query log', icon: <Activity /> },
      { to: '/lookup', label: 'Lookup tool', icon: <Search /> },
    ],
  },
  {
    title: 'Cluster',
    items: [
      { to: '/nodes', label: 'Nodes', icon: <Server /> },
      { to: '/tls', label: 'TLS certificates', icon: <Lock /> },
    ],
  },
  {
    title: 'Manage',
    items: [
      { to: '/settings', label: 'Settings', icon: <SettingsIcon /> },
      { to: '/access', label: 'Users & API tokens', icon: <Users /> },
      { to: '/audit', label: 'Audit log', icon: <FileClock /> },
      { to: '/backup', label: 'Backup & restore', icon: <DatabaseBackup /> },
    ],
  },
];

function whereAmI(path: string) {
  for (const g of NAV)
    for (const i of g.items)
      if (i.to === '/' ? path === '/' : path === i.to || path.startsWith(`${i.to}/`)) return { section: g.title, page: i };
  return null;
}

function Breadcrumb() {
  const here = whereAmI(useLocation().pathname);
  useEffect(() => {
    document.title = here ? `${here.page.label} · WarrenDNS` : 'WarrenDNS';
  }, [here?.page.label]);
  if (!here) return null;
  return (
    <nav aria-label='Breadcrumb' className='flex items-center gap-2 text-muted max-lg:hidden'>
      <ChevronRight size={16} aria-hidden />
      {here.section && (
        <>
          <span>{here.section}</span>
          <ChevronRight size={16} aria-hidden />
        </>
      )}
      <Link to={here.page.to} className='text-muted hover:text-fg' aria-current='page'>
        {here.page.label}
      </Link>
    </nav>
  );
}

function UpdateAlert() {
  const { data } = useLoad(() => api.get<NodesResponse>('/api/nodes'), [], 60000);
  if (!data) return null;
  const outdated = data.nodes.filter((n) => nodeOutdated(n, data.target_version));
  if (!outdated.length) return null;
  const running = outdated.filter((n) => n.update?.state.phase === 'running').length;
  const names = outdated.length <= 2 ? outdated.map((n) => n.name).join(' and ') : `${outdated.length} nodes`;
  return (
    <div role='status' className='mx-1 mt-6 rounded-lg border border-[#f2dcac] bg-warn-soft p-3 text-[13px] leading-[1.45] text-[#5e3a00]'>
      <div className='flex items-center gap-2 font-semibold text-warn'>
        <ArrowUpCircle size={16} className='flex-none' />
        Update available
      </div>
      <p className='mt-1'>
        WarrenDNS <b>v{data.target_version}</b> is available for {names}.{running > 0 && ` ${running} updating now.`}
      </p>
      <Link to='/nodes' className='btn btn-sm mt-2.5 w-full justify-center hover:no-underline'>
        Review nodes
      </Link>
    </div>
  );
}

function Sidebar({ open }: { open: boolean }) {
  return (
    <nav
      id='main-nav'
      className={`flex flex-col overflow-y-auto border-r border-line bg-surface px-2.5 pt-3 pb-6 max-md:fixed max-md:top-14 max-md:bottom-0 max-md:left-0 max-md:z-30 max-md:w-66 max-md:shadow-[0_12px_40px_rgba(0,0,0,.25)] md:sticky md:top-14 md:h-[calc(100vh-56px)] ${open ? '' : 'max-md:hidden'}`}
      aria-label='Main'
    >
      {NAV.map((group) => (
        <Fragment key={group.title || 'top'}>
          {group.title && <div className='mx-2.5 mt-4 mb-1.5 text-[11px] font-semibold tracking-[0.06em] text-faint uppercase'>{group.title}</div>}
          {group.items.map((i) => (
            <NavItem key={i.to} to={i.to} end={i.to === '/'} icon={i.icon}>
              {i.label}
            </NavItem>
          ))}
        </Fragment>
      ))}
      <div className='mt-auto'>
        <UpdateAlert />
      </div>
    </nav>
  );
}

function UpdateBadge() {
  const { data } = useLoad(() => api.get<UpdateInfo>('/api/update'), [], 60000);
  const first = useRef<string | null>(null);
  useEffect(() => {
    if (!data) return;
    if (first.current === null) first.current = data.current;
    else if (first.current !== data.current) location.reload();
  }, [data]);
  if (!data?.available) return null;
  return (
    <Link to='/nodes' className='badge warn hover:no-underline' title='See the Nodes page'>
      <ArrowUpCircle />
      <span className='max-sm:sr-only'>WarrenDNS {data.check.latest?.version} is available</span>
    </Link>
  );
}

function Topbar({ me, logout, menuOpen, setMenuOpen }: { me: Caller; logout: () => void; menuOpen: boolean; setMenuOpen: (v: boolean) => void }) {
  return (
    <header className='sticky top-0 z-40 col-span-full flex items-center gap-4 border-b border-line bg-surface px-5 max-md:gap-2.5 max-md:px-3'>
      <button
        className='btn btn-ghost btn-icon text-fg md:hidden'
        aria-label={menuOpen ? 'Close menu' : 'Open menu'}
        aria-expanded={menuOpen}
        aria-controls='main-nav'
        onClick={() => setMenuOpen(!menuOpen)}
      >
        {menuOpen ? <X /> : <Menu />}
      </button>
      <a className={brandClass} href='/'>
        <Logo />
        WarrenDNS
      </a>
      <Breadcrumb />
      <span className='flex-1' />
      <UpdateBadge />
      <span className='flex items-center gap-2.5 text-muted'>
        {me.role === 'viewer' ? (
          <span className='badge max-sm:hidden'>Read-only</span>
        ) : (
          <span className='badge info max-sm:hidden'>
            <KeyRound />
            Admin
          </span>
        )}
        <span className='grid size-7.5 place-items-center rounded-full bg-primary-soft text-[13px] font-semibold text-primary uppercase' title={me.name}>
          {me.name.replace(/^token:/, '').slice(0, 2)}
        </span>
        <span className='text-small max-sm:hidden'>{me.name}</span>
        <button className='btn btn-sm' onClick={logout} title='Sign out' aria-label='Sign out'>
          <LogOut /> <span className='max-sm:hidden'>Sign out</span>
        </button>
      </span>
    </header>
  );
}

export default function App() {
  const [setup, setSetup] = useState<SetupInfo | null | undefined>(undefined);
  useEffect(() => {
    api
      .get<SetupInfo>('/api/setup')
      .then(setSetup)
      .catch(() => setSetup(null));
  }, []);
  if (setup === undefined) return <Loading />;
  if (setup?.setup) return <Setup info={setup} />;
  if (setup?.role === 'node' && setup.controller_url) {
    location.replace(setup.controller_url);
    return <Loading />;
  }
  return <Console />;
}

function safeNext(next: string | null) {
  return next && next.startsWith('/') && !next.startsWith('//') ? next : '/';
}

function Console() {
  const [me, setMe] = useState<Caller | null | undefined>(undefined);
  const nav = useNavigate();
  const loc = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  // drawer on mobile, close after nav
  useEffect(() => setMenuOpen(false), [loc.pathname]);
  // #anchors only exist once the page has loaded
  useEffect(() => {
    if (!loc.hash) {
      window.scrollTo(0, 0);
      return;
    }
    let tries = 0;
    const t = setInterval(() => {
      const el = document.getElementById(decodeURIComponent(loc.hash.slice(1)));
      if (el) el.scrollIntoView({ block: 'start' });
      if (el || ++tries > 40) clearInterval(t);
    }, 50);
    return () => clearInterval(t);
  }, [loc.pathname, loc.hash]);
  useEffect(() => {
    if (!menuOpen) return;
    const h = (e: KeyboardEvent) => e.key === 'Escape' && setMenuOpen(false);
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [menuOpen]);

  const load = useCallback(async () => {
    try {
      setMe(await api.get<Caller>('/api/auth/me'));
    } catch {
      setMe(null);
    }
  }, []);

  useEffect(() => {
    load();
    setUnauthorizedHandler(() => setMe(null));
  }, [load]);

  const logout = useCallback(async () => {
    await api.post('/api/auth/logout').catch(() => {});
    setMe(null);
    nav('/login');
  }, [nav]);

  if (me === undefined) return <Loading />;
  if (me === null) {
    if (loc.pathname !== '/login') {
      const here = loc.pathname + loc.search;
      return <Navigate to={here === '/' ? '/login' : `/login?next=${encodeURIComponent(here)}`} replace />;
    }
    return <Login onLogin={setMe} />;
  }

  return (
    <SessionContext.Provider value={{ me, logout }}>
      <div className='grid min-h-screen grid-cols-1 grid-rows-[56px_1fr] md:grid-cols-[248px_1fr]'>
        <Topbar me={me} logout={logout} menuOpen={menuOpen} setMenuOpen={setMenuOpen} />
        <Sidebar open={menuOpen} />
        {menuOpen && <div className='fixed inset-0 top-14 z-20 bg-[rgba(20,22,26,0.45)] md:hidden' onClick={() => setMenuOpen(false)} aria-hidden />}
        <main className='min-w-0 px-8 pt-7 pb-16 max-md:px-4 max-md:pt-5'>
          <Routes>
            <Route path='/' element={<Dashboard />} />
            <Route path='/zones' element={<Zones />} />
            <Route path='/zones/:id/*' element={<ZoneDetail />} />
            <Route path='/forwarders' element={<Forwarders />} />
            <Route path='/upstreams' element={<Upstreams />} />
            <Route path='/blocklists' element={<Blocklists />} />
            <Route path='/rules' element={<Rules />} />
            <Route path='/clients' element={<ClientRules />} />
            <Route path='/querylog' element={<QueryLog />} />
            <Route path='/lookup' element={<Lookup />} />
            <Route path='/nodes' element={<Nodes />} />
            <Route path='/nodes/join/:id' element={<JoinApprove />} />
            <Route path='/tls' element={<TlsPage />} />
            <Route path='/settings' element={<SettingsPage />} />
            <Route path='/access' element={<Access />} />
            <Route path='/audit' element={<Audit />} />
            <Route path='/backup' element={<Backup />} />
            <Route path='/login' element={<Navigate to={safeNext(new URLSearchParams(loc.search).get('next'))} replace />} />
            <Route
              path='*'
              element={
                <div className='mx-auto flex w-full max-w-310 flex-col gap-5'>
                  <h1>Not found</h1>
                  <span className='text-muted'>
                    <Ban size={14} /> This page does not exist.
                  </span>
                </div>
              }
            />
          </Routes>
        </main>
      </div>
    </SessionContext.Provider>
  );
}
