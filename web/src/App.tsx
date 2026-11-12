import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import {
  Activity,
  ArrowRightLeft,
  Ban,
  Boxes,
  ChevronRight,
  CircleArrowUp,
  DatabaseBackup,
  FileClock,
  Globe,
  KeyRound,
  LayoutDashboard,
  ListChecks,
  Lock,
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
import { api, can, nodeOutdated, permissionLabel, seesZones, setUnauthorizedHandler, type Caller, type NodesResponse, type SetupInfo, type UpdateInfo } from './api';
import { Empty, Loading, PageHead, SessionContext, useLoad, useSession } from './components/ui';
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
import Account from './pages/Account';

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

function NavItem({ to, icon, children, end, extra }: { to: string; icon: ReactNode; children: ReactNode; end?: boolean; extra?: ReactNode }) {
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
      {extra && <span className='-my-1 ml-auto flex'>{extra}</span>}
    </NavLink>
  );
}

type Access = (me: Caller) => boolean;
const viewer: Access = (me) => can(me, 'cluster_viewer');
// what each page needs, the API checks the same
const NAV: { title: string; items: { to: string; label: string; icon: ReactNode; need: Access; needs: string }[] }[] = [
  { title: '', items: [{ to: '/', label: 'Overview', icon: <LayoutDashboard />, need: viewer, needs: 'Cluster viewer' }] },
  {
    title: 'DNS',
    items: [
      { to: '/zones', label: 'Zones & records', icon: <Globe />, need: seesZones, needs: 'a group with zones, Zone admin or Cluster viewer' },
      { to: '/forwarders', label: 'Conditional forwarding', icon: <ArrowRightLeft />, need: viewer, needs: 'Cluster viewer' },
      { to: '/upstreams', label: 'Upstream resolvers', icon: <Network />, need: viewer, needs: 'Cluster viewer' },
    ],
  },
  {
    title: 'Filtering',
    items: [
      { to: '/blocklists', label: 'Blocklists', icon: <ShieldCheck />, need: viewer, needs: 'Cluster viewer' },
      { to: '/rules', label: 'Allow & block rules', icon: <ListChecks />, need: viewer, needs: 'Cluster viewer' },
      { to: '/clients', label: 'Client rules', icon: <Boxes />, need: viewer, needs: 'Cluster viewer' },
    ],
  },
  {
    title: 'Analytics',
    items: [
      { to: '/querylog', label: 'Query log', icon: <Activity />, need: viewer, needs: 'Cluster viewer' },
      { to: '/lookup', label: 'Lookup tool', icon: <Search />, need: viewer, needs: 'Cluster viewer' },
    ],
  },
  {
    title: 'Cluster',
    items: [
      { to: '/nodes', label: 'Nodes', icon: <Server />, need: viewer, needs: 'Cluster viewer' },
      { to: '/tls', label: 'TLS certificates', icon: <Lock />, need: viewer, needs: 'Cluster viewer' },
    ],
  },
  {
    title: 'Manage',
    items: [
      { to: '/settings', label: 'Settings', icon: <SettingsIcon />, need: viewer, needs: 'Cluster viewer' },
      { to: '/access', label: 'Users & groups', icon: <Users />, need: (me) => can(me, 'user_admin'), needs: 'User admin' },
      { to: '/audit', label: 'Audit log', icon: <FileClock />, need: (me) => can(me, 'cluster_viewer') || can(me, 'user_admin'), needs: 'Cluster viewer or User admin' },
      { to: '/backup', label: 'Backup & restore', icon: <DatabaseBackup />, need: viewer, needs: 'Cluster viewer' },
    ],
  },
];

const navItem = (to: string) => NAV.flatMap((g) => g.items).find((i) => i.to === to)!;

// the first page the caller may open
function home(me: Caller) {
  return NAV.flatMap((g) => g.items).find((i) => i.need(me))?.to ?? null;
}

function NoAccess({ page }: { page?: { label: string; needs: string } }) {
  const { me } = useSession();
  return (
    <div className='mx-auto flex w-full max-w-310 flex-col gap-5'>
      <PageHead title={page?.label ?? 'Welcome'} />
      <div className='rounded-lg border border-line bg-surface shadow-card'>
        <Empty icon={<Lock />} title={page ? 'No access to this page' : 'No access yet'}>
          <p className='max-w-130'>
            {page ? (
              <>
                This page needs <b className='font-semibold text-fg'>{page.needs}</b>. You are signed in as <b className='font-semibold text-fg'>{me.name}</b>.
              </>
            ) : (
              <>
                You are signed in as <b className='font-semibold text-fg'>{me.name}</b>, but no permission or group gives you access to anything yet. A user admin can grant it.
              </>
            )}
          </p>
        </Empty>
      </div>
    </div>
  );
}

// a page the caller may not open says so, its requests would all fail
function Gate({ to, children }: { to: string; children: ReactNode }) {
  const { me } = useSession();
  const item = navItem(to);
  return item.need(me) ? children : <NoAccess page={item} />;
}

function Home() {
  const { me } = useSession();
  if (viewer(me)) return <Dashboard />;
  const to = home(me);
  return to ? <Navigate to={to} replace /> : <NoAccess />;
}

const ACCOUNT = { to: '/account', label: 'Your account' };

function whereAmI(path: string) {
  if (path === ACCOUNT.to) return { section: '', page: ACCOUNT };
  for (const g of NAV) for (const i of g.items) if (i.to === '/' ? path === '/' : path === i.to || path.startsWith(`${i.to}/`)) return { section: g.title, page: i };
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

type PendingUpdate = { version: string; names: string; running: number };

// nodes behind the version the cluster should run, null while there are none
function usePendingUpdate(enabled: boolean): PendingUpdate | null {
  const { data } = useLoad(() => (enabled ? api.get<NodesResponse>('/api/nodes') : Promise.resolve(null)), [enabled], 60000);
  if (!data) return null;
  const outdated = data.nodes.filter((n) => nodeOutdated(n, data.target_version));
  if (!outdated.length) return null;
  return {
    version: data.target_version,
    names: outdated.length <= 2 ? outdated.map((n) => n.name).join(' and ') : `${outdated.length} nodes`,
    running: outdated.filter((n) => n.update?.state.phase === 'running').length,
  };
}

// closing the notice hides it for this version only, a newer one shows it again
const DISMISSED_KEY = 'warren.update-dismissed';

function useDismissedUpdate() {
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(DISMISSED_KEY));
  const dismiss = (version: string) => {
    localStorage.setItem(DISMISSED_KEY, version);
    setDismissed(version);
  };
  return [dismissed, dismiss] as const;
}

function UpdateAlert({ update, onClose }: { update: PendingUpdate; onClose: () => void }) {
  return (
    <div role='status' className='mx-2.5 mb-3 rounded-lg border border-[#f2dcac] bg-warn-soft p-3 text-[13px] leading-[1.45] text-[#5e3a00]'>
      <div className='flex items-center gap-2 font-semibold text-warn'>
        <CircleArrowUp size={16} className='flex-none' />
        Update available
        <button className='btn btn-ghost btn-sm btn-icon -my-1 -mr-1.5 ml-auto text-[#5e3a00] hover:bg-[#f7e7c4]' onClick={onClose} title='Close' aria-label='Close the update notice'>
          <X />
        </button>
      </div>
      <p className='mt-1'>
        WarrenDNS <b>v{update.version}</b> is available for {update.names}.{update.running > 0 && ` ${update.running} updating now.`}
      </p>
      <Link to='/nodes' className='btn btn-sm mt-2.5 w-full justify-center hover:no-underline'>
        Review nodes
      </Link>
    </div>
  );
}

function Sidebar({ open }: { open: boolean }) {
  const { me, logout } = useSession();
  const groups = NAV.map((g) => ({ ...g, items: g.items.filter((i) => i.need(me)) })).filter((g) => g.items.length);
  const update = usePendingUpdate(viewer(me));
  const [dismissed, dismiss] = useDismissedUpdate();
  const closed = update !== null && dismissed === update.version;
  // once the notice is closed, the Nodes item keeps a reminder
  const extra = (to: string) =>
    to === '/nodes' && closed ? (
      <span className='text-warn [&>svg]:size-4' title={`WarrenDNS v${update.version} is available for ${update.names}`}>
        <CircleArrowUp aria-label='Update available' />
      </span>
    ) : undefined;
  return (
    <div
      id='main-nav'
      className={`flex flex-col border-r border-line bg-surface max-md:fixed max-md:top-14 max-md:bottom-0 max-md:left-0 max-md:z-30 max-md:w-66 max-md:shadow-[0_12px_40px_rgba(0,0,0,.25)] md:sticky md:top-14 md:h-[calc(100vh-56px)] ${open ? '' : 'max-md:hidden'}`}
    >
      <nav className='flex min-h-0 flex-1 flex-col overflow-y-auto px-2.5 pt-3 pb-4' aria-label='Main'>
        {groups.map((group) => (
          <Fragment key={group.title || 'top'}>
            {group.title && <div className='mx-2.5 mt-4 mb-1.5 text-[11px] font-semibold tracking-[0.06em] text-faint uppercase'>{group.title}</div>}
            {group.items.map((i) => (
              <NavItem key={i.to} to={i.to} end={i.to === '/'} icon={i.icon} extra={extra(i.to)}>
                {i.label}
              </NavItem>
            ))}
          </Fragment>
        ))}
      </nav>
      {update && !closed && <UpdateAlert update={update} onClose={() => dismiss(update.version)} />}
      <UserMenu me={me} logout={logout} />
    </div>
  );
}

// who is signed in, at the bottom of the sidebar
function UserMenu({ me, logout }: { me: Caller; logout: () => void }) {
  const access = accessSummary(me);
  return (
    <div className='flex items-center gap-1 border-t border-line px-2.5 py-2.5'>
      <NavLink
        to={ACCOUNT.to}
        title='Your account'
        className={({ isActive }) => `flex min-w-0 flex-1 items-center gap-2.5 rounded-md px-1.5 py-1 text-fg hover:no-underline ${isActive ? 'bg-primary-soft' : 'hover:bg-surface-2'}`}
      >
        <span className='grid size-8 flex-none place-items-center rounded-full bg-primary-soft text-[13px] font-semibold text-primary uppercase' aria-hidden>
          {me.name.replace(/^token:/, '').slice(0, 2)}
        </span>
        <span className='min-w-0 flex-1'>
          <span className='block truncate font-medium'>{me.name}</span>
          <span className={`flex items-center gap-1 text-small [&>svg]:size-3.5 ${access.writes ? 'text-primary' : 'text-muted'}`}>
            {access.writes && <KeyRound />}
            {access.label}
          </span>
        </span>
      </NavLink>
      <button className='btn btn-ghost btn-sm btn-icon' onClick={logout} title='Sign out'>
        <LogOut />
        <span className='sr-only'>Sign out</span>
      </button>
    </div>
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
  // the sidebar shows the update on desktop, this badge is for the collapsed menu
  return (
    <Link to='/nodes' className='badge warn hover:no-underline md:hidden' title='See the Nodes page'>
      <CircleArrowUp />
      <span className='max-sm:sr-only'>WarrenDNS {data.check.latest?.version} is available</span>
    </Link>
  );
}

// a few words for what the caller may do, details has all of it
function accessSummary(me: Caller) {
  const perms = me.permissions.map(permissionLabel);
  const zones = Object.keys(me.zones).length;
  const details = [...perms, ...(zones ? [`${zones} ${zones === 1 ? 'zone' : 'zones'} from groups`] : [])].join('\n') || 'No permissions';
  const all = can(me, 'cluster_admin') && can(me, 'user_admin') && can(me, 'zone_admin');
  const writes = me.permissions.some((p) => p !== 'cluster_viewer') || Object.values(me.zones).some((l) => l !== 'view');
  const label = all ? 'Admin' : perms.length === 1 && !zones ? perms[0] : writes ? 'Limited access' : 'Read-only';
  return { label, details, writes };
}

function Topbar({ me, menuOpen, setMenuOpen }: { me: Caller; menuOpen: boolean; setMenuOpen: (v: boolean) => void }) {
  return (
    <header className='sticky top-0 z-40 col-span-full flex items-center gap-4 border-b border-line bg-surface px-5 max-md:gap-2.5 max-md:px-3'>
      <button className='btn btn-ghost btn-icon text-fg md:hidden' aria-label={menuOpen ? 'Close menu' : 'Open menu'} aria-expanded={menuOpen} aria-controls='main-nav' onClick={() => setMenuOpen(!menuOpen)}>
        {menuOpen ? <X /> : <Menu />}
      </button>
      <a className={brandClass} href='/'>
        <Logo />
        WarrenDNS
      </a>
      <Breadcrumb />
      <span className='flex-1' />
      {viewer(me) && <UpdateBadge />}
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
        <Topbar me={me} menuOpen={menuOpen} setMenuOpen={setMenuOpen} />
        <Sidebar open={menuOpen} />
        {menuOpen && <div className='fixed inset-0 top-14 z-20 bg-[rgba(20,22,26,0.45)] md:hidden' onClick={() => setMenuOpen(false)} aria-hidden />}
        <main className='min-w-0 px-8 pt-7 pb-16 max-md:px-4 max-md:pt-5'>
          <Routes>
            <Route path='/' element={<Home />} />
            <Route
              path='/zones'
              element={
                <Gate to='/zones'>
                  <Zones />
                </Gate>
              }
            />
            <Route
              path='/zones/:id/*'
              element={
                <Gate to='/zones'>
                  <ZoneDetail />
                </Gate>
              }
            />
            <Route
              path='/forwarders'
              element={
                <Gate to='/forwarders'>
                  <Forwarders />
                </Gate>
              }
            />
            <Route
              path='/upstreams'
              element={
                <Gate to='/upstreams'>
                  <Upstreams />
                </Gate>
              }
            />
            <Route
              path='/blocklists'
              element={
                <Gate to='/blocklists'>
                  <Blocklists />
                </Gate>
              }
            />
            <Route
              path='/rules'
              element={
                <Gate to='/rules'>
                  <Rules />
                </Gate>
              }
            />
            <Route
              path='/clients'
              element={
                <Gate to='/clients'>
                  <ClientRules />
                </Gate>
              }
            />
            <Route
              path='/querylog'
              element={
                <Gate to='/querylog'>
                  <QueryLog />
                </Gate>
              }
            />
            <Route
              path='/lookup'
              element={
                <Gate to='/lookup'>
                  <Lookup />
                </Gate>
              }
            />
            <Route
              path='/nodes'
              element={
                <Gate to='/nodes'>
                  <Nodes />
                </Gate>
              }
            />
            <Route
              path='/nodes/join/:id'
              element={
                <Gate to='/nodes'>
                  <JoinApprove />
                </Gate>
              }
            />
            <Route
              path='/tls'
              element={
                <Gate to='/tls'>
                  <TlsPage />
                </Gate>
              }
            />
            <Route
              path='/settings'
              element={
                <Gate to='/settings'>
                  <SettingsPage />
                </Gate>
              }
            />
            <Route
              path='/access'
              element={
                <Gate to='/access'>
                  <Access />
                </Gate>
              }
            />
            <Route
              path='/audit'
              element={
                <Gate to='/audit'>
                  <Audit />
                </Gate>
              }
            />
            <Route path='/account' element={<Account />} />
            <Route
              path='/backup'
              element={
                <Gate to='/backup'>
                  <Backup />
                </Gate>
              }
            />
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
