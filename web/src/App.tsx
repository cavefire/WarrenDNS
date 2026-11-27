import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { Badge, Button, CommandPalette, Dialog, DropdownMenu, LinkButton, Sidebar, useSidebar } from '@cloudflare/kumo';
import {
  ArrowCircleUpIcon,
  ArrowLeftIcon,
  ArrowsDownUpIcon,
  BookOpenIcon,
  CaretDownIcon,
  CaretUpDownIcon,
  ChartBarIcon,
  CheckIcon,
  GearSixIcon,
  GlobeHemisphereWestIcon,
  HardDrivesIcon,
  HouseIcon,
  KeyIcon,
  ListBulletsIcon,
  ListIcon,
  LockIcon,
  MagnifyingGlassIcon,
  MonitorIcon,
  MoonIcon,
  ShieldCheckIcon,
  SignOutIcon,
  SunIcon,
  UserIcon,
  XIcon,
} from '@phosphor-icons/react';
import {
  api,
  APP_VERSION,
  can,
  DOCS_URL,
  ZONES_CHANGED,
  nodeOutdated,
  permissionLabel,
  seesZones,
  setUnauthorizedHandler,
  type Caller,
  type NodesResponse,
  type SetupInfo,
  type UpdateInfo,
  type ZoneSummary,
} from './api';
import { Empty, ErrorBoundary, focusOrigin, focusPage, Loading, Page, restoreFocus, SessionContext, useLoad, useSession } from './components/ui';
import { setThemePref, themePref, type ThemePref } from './theme';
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

const REPO_URL = 'https://github.com/cavefire/WarrenDNS';

export const brandClass = 'flex items-center gap-2.5 text-base font-semibold text-kumo-default hover:no-underline';

export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox='0 0 32 32' aria-hidden className='flex-none'>
      <rect width='32' height='32' rx='7' fill='#f6821f' />
      <path d='M5 9.5H12.5M19.5 9.5H27M16 9.5V17M16 17L9.5 23M16 17L22.5 23' fill='none' stroke='#fff' strokeWidth='2.6' strokeLinecap='round' />
      <circle cx='16' cy='17' r='2.8' fill='#fff' />
      <circle cx='9.5' cy='23.5' r='2.8' fill='#fff' />
      <circle cx='22.5' cy='23.5' r='2.8' fill='#fff' />
    </svg>
  );
}

type Access = (me: Caller) => boolean;
const viewer: Access = (me) => can(me, 'cluster_viewer');
type NavPage = { to: string; label: string; need: Access; needs: string };
type NavGroup = { title: string; icon: ReactNode; items: NavPage[] };
const OVERVIEW: NavPage = { to: '/', label: 'Overview', need: viewer, needs: 'Cluster viewer' };
const NAV: NavGroup[] = [
  {
    title: 'DNS',
    icon: <GlobeHemisphereWestIcon size={16} className='shrink-0' />,
    items: [
      { to: '/zones', label: 'Zones', need: seesZones, needs: 'a group with zones, Zone admin or Cluster viewer' },
      { to: '/forwarders', label: 'Conditional forwarding', need: viewer, needs: 'Cluster viewer' },
      { to: '/upstreams', label: 'Upstream resolvers', need: viewer, needs: 'Cluster viewer' },
    ],
  },
  {
    title: 'Filtering',
    icon: <ShieldCheckIcon size={16} className='shrink-0' />,
    items: [
      { to: '/blocklists', label: 'Blocklists', need: viewer, needs: 'Cluster viewer' },
      { to: '/rules', label: 'Allow & block rules', need: viewer, needs: 'Cluster viewer' },
      { to: '/clients', label: 'Client rules', need: viewer, needs: 'Cluster viewer' },
    ],
  },
  {
    title: 'Analytics',
    icon: <ChartBarIcon size={16} className='shrink-0' />,
    items: [
      { to: '/querylog', label: 'Query log', need: viewer, needs: 'Cluster viewer' },
      { to: '/lookup', label: 'Lookup tool', need: viewer, needs: 'Cluster viewer' },
    ],
  },
  {
    title: 'Cluster',
    icon: <HardDrivesIcon size={16} className='shrink-0' />,
    items: [
      { to: '/nodes', label: 'Nodes', need: viewer, needs: 'Cluster viewer' },
      { to: '/tls', label: 'TLS certificates', need: viewer, needs: 'Cluster viewer' },
    ],
  },
  {
    title: 'Manage',
    icon: <GearSixIcon size={16} className='shrink-0' />,
    items: [
      { to: '/settings', label: 'Settings', need: viewer, needs: 'Cluster viewer' },
      { to: '/access', label: 'Users & groups', need: (me) => can(me, 'user_admin'), needs: 'User admin' },
      { to: '/audit', label: 'Audit log', need: (me) => can(me, 'cluster_viewer') || can(me, 'user_admin'), needs: 'Cluster viewer or User admin' },
      { to: '/backup', label: 'Backup & restore', need: viewer, needs: 'Cluster viewer' },
    ],
  },
];

const ALL_PAGES = [OVERVIEW, ...NAV.flatMap((g) => g.items)];
const navItem = (to: string) => ALL_PAGES.find((i) => i.to === to)!;

function home(me: Caller) {
  return ALL_PAGES.find((i) => i.need(me))?.to ?? null;
}

const isAt = (path: string, to: string) => (to === '/' ? path === '/' : path === to || path.startsWith(`${to}/`));

function NoAccess({ page }: { page?: { label: string; needs: string } }) {
  const { me } = useSession();
  return (
    <Page title={page?.label ?? 'Welcome'}>
      <div className='rounded-lg bg-kumo-base shadow-xs ring ring-kumo-line'>
        <Empty icon={<LockIcon />} title={page ? 'No access to this page' : 'No access yet'}>
          <p>
            {page ? (
              <>
                This page needs <b className='font-semibold text-kumo-default'>{page.needs}</b>. You are signed in as <b className='font-semibold text-kumo-default'>{me.name}</b>.
              </>
            ) : (
              <>
                You are signed in as <b className='font-semibold text-kumo-default'>{me.name}</b>, but no permission or group gives you access to anything yet. A user admin can grant it.
              </>
            )}
          </p>
        </Empty>
      </div>
    </Page>
  );
}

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
  if (isAt(path, '/')) return { section: '', page: OVERVIEW };
  for (const g of NAV) for (const i of g.items) if (isAt(path, i.to)) return { section: g.title, page: i };
  return null;
}

type PendingUpdate = { version: string; names: string; running: number };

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

// dismissed per version, a newer one shows again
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
    <div role='status' className='mx-2 mb-2 rounded-lg bg-kumo-warning-tint p-3 text-sm ring ring-kumo-warning/40'>
      <div className='flex items-center gap-2 font-medium text-kumo-warning'>
        <ArrowCircleUpIcon size={16} weight='fill' className='flex-none' />
        Update available
        <Button variant='ghost' size='xs' shape='square' className='-my-1 -mr-1 ml-auto' icon={<XIcon />} aria-label='Close the update notice' onClick={onClose} />
      </div>
      <p className='mt-1 text-kumo-default'>
        WarrenDNS <b>v{update.version}</b> is available for {update.names}.{update.running > 0 && ` ${update.running} updating now.`}
      </p>
      <LinkButton href='/nodes' size='sm' className='mt-2.5 w-full'>
        Review nodes
      </LinkButton>
    </div>
  );
}

function useZones(enabled: boolean, key: string) {
  const { data, reload } = useLoad(() => (enabled ? api.get<ZoneSummary[]>('/api/zones') : Promise.resolve([] as ZoneSummary[])), [enabled, key]);
  useEffect(() => {
    window.addEventListener(ZONES_CHANGED, reload);
    return () => window.removeEventListener(ZONES_CHANGED, reload);
  }, [reload]);
  return data ?? [];
}

function zoneIdOf(path: string) {
  return /^\/zones\/([^/]+)/.exec(path)?.[1] ?? null;
}

const ZONE_PAGES = [
  { sub: '', label: 'DNS records', icon: <ListBulletsIcon size={16} className='shrink-0' /> },
  { sub: '/settings', label: 'Zone settings', icon: <GearSixIcon size={16} className='shrink-0' /> },
  { sub: '/import-export', label: 'Import & export', icon: <ArrowsDownUpIcon size={16} className='shrink-0' /> },
];

function QuickSearchButton({ onOpen }: { onOpen: () => void }) {
  const { state, isMobile } = useSidebar();
  if (state === 'collapsed' && !isMobile)
    return (
      <Sidebar.Menu>
        <Sidebar.MenuButton icon={<MagnifyingGlassIcon size={16} className='shrink-0' />} tooltip='Quick search (⌘K)' onClick={onOpen} aria-label='Quick search' />
      </Sidebar.Menu>
    );
  // line up with the menu items (px-3, 16px icon, gap-3)
  return (
    <button
      type='button'
      onClick={onOpen}
      className='flex h-8.5 w-full cursor-pointer items-center gap-3 rounded-lg bg-kumo-control px-3 text-sm text-kumo-subtle shadow-xs ring ring-kumo-line hover:ring-kumo-interact'
    >
      <MagnifyingGlassIcon size={16} className='shrink-0' />
      <span className='flex-1 text-left'>Quick search…</span>
      <kbd className='font-sans text-xs'>⌘K</kbd>
    </button>
  );
}

function AppSidebar({ zone, onSearch }: { zone: ZoneSummary | null; onSearch: () => void }) {
  const { me } = useSession();
  const path = useLocation().pathname;
  const { setOpenMobile, isMobile } = useSidebar();
  const groups = NAV.map((g) => ({ ...g, items: g.items.filter((i) => i.need(me)) })).filter((g) => g.items.length);
  const update = usePendingUpdate(viewer(me));
  const [dismissed, dismiss] = useDismissedUpdate();
  const closed = update !== null && dismissed === update.version;
  const activeGroup = groups.find((g) => g.items.some((i) => isAt(path, i.to)))?.title;
  const [open, setOpen] = useState<Set<string>>(() => new Set(activeGroup ? [activeGroup] : []));
  useEffect(() => {
    if (activeGroup) setOpen((o) => (o.has(activeGroup) ? o : new Set([...o, activeGroup])));
  }, [activeGroup]);
  useEffect(() => setOpenMobile(false), [path, setOpenMobile]);
  const zoneId = zoneIdOf(path);

  return (
    <Sidebar id='main-nav' aria-label='Main' className='md:sticky md:top-0 md:h-svh'>
      <Sidebar.Header className='h-header border-b border-kumo-line px-2.75'>
        {/* 11px so the logo sits on the collapsed rail's center */}
        <a className={`${brandClass} min-w-0 px-1`} href='/'>
          <Logo size={26} />
          <span className='truncate group-data-[state=collapsed]/sidebar:hidden'>WarrenDNS</span>
        </a>
      </Sidebar.Header>
      <Sidebar.Content>
        <div className='pt-3 pb-3'>
          <QuickSearchButton onOpen={onSearch} />
        </div>
        <Sidebar.SlidingViews activeKey={zoneId ? 'zone' : 'main'} direction={zoneId ? 'right' : 'left'}>
          <Sidebar.SlidingView value='main'>
            <Sidebar.Group>
              <Sidebar.Menu>
                {OVERVIEW.need(me) && (
                  <Sidebar.MenuButton icon={<HouseIcon size={16} className='shrink-0' />} href='/' active={path === '/'} aria-current={path === '/' ? 'page' : undefined} tooltip='Overview'>
                    Overview
                  </Sidebar.MenuButton>
                )}
                {groups.map((g) => (
                  <Sidebar.MenuItem key={g.title}>
                    <Sidebar.Collapsible
                      open={open.has(g.title)}
                      onOpenChange={(v: boolean) =>
                        setOpen((o) => {
                          const n = new Set(o);
                          if (v) n.add(g.title);
                          else n.delete(g.title);
                          return n;
                        })
                      }
                    >
                      <Sidebar.CollapsibleTrigger
                        render={
                          <Sidebar.MenuButton icon={g.icon} tooltip={g.title}>
                            {g.title}
                            {g.items.some((i) => i.to === '/nodes') && update && closed && (
                              <span className='ml-auto text-kumo-warning' title={`WarrenDNS v${update.version} is available for ${update.names}`}>
                                <ArrowCircleUpIcon size={16} weight='fill' aria-label='Update available' />
                              </span>
                            )}
                            <Sidebar.MenuChevron />
                          </Sidebar.MenuButton>
                        }
                      />
                      <Sidebar.CollapsibleContent>
                        <Sidebar.MenuSub>
                          {g.items.map((i) => {
                            const active = isAt(path, i.to) && !(i.to === '/zones' && zoneId);
                            return (
                              <Sidebar.MenuSubButton key={i.to} href={i.to} active={active} aria-current={active ? 'page' : undefined}>
                                {i.label}
                              </Sidebar.MenuSubButton>
                            );
                          })}
                        </Sidebar.MenuSub>
                      </Sidebar.CollapsibleContent>
                    </Sidebar.Collapsible>
                  </Sidebar.MenuItem>
                ))}
              </Sidebar.Menu>
            </Sidebar.Group>
          </Sidebar.SlidingView>
          <Sidebar.SlidingView value='zone'>
            <Sidebar.Group>
              <Sidebar.Menu>
                <Sidebar.MenuButton icon={<ArrowLeftIcon size={16} className='shrink-0' />} href='/zones' className='bg-kumo-recessed' tooltip='Back to zones'>
                  Back to zones
                </Sidebar.MenuButton>
              </Sidebar.Menu>
            </Sidebar.Group>
            <Sidebar.Separator />
            <Sidebar.Group>
              {zone && <Sidebar.GroupLabel className='truncate'>{zone.name}</Sidebar.GroupLabel>}
              <Sidebar.Menu>
                {zoneId &&
                  ZONE_PAGES.map((p) => {
                    const to = `/zones/${zoneId}${p.sub}`;
                    return (
                      <Sidebar.MenuButton key={p.sub} icon={p.icon} href={to} active={path === to} aria-current={path === to ? 'page' : undefined} tooltip={p.label}>
                        {p.label}
                      </Sidebar.MenuButton>
                    );
                  })}
              </Sidebar.Menu>
            </Sidebar.Group>
          </Sidebar.SlidingView>
        </Sidebar.SlidingViews>
      </Sidebar.Content>
      {!isMobile && (
        <Sidebar.Footer className='group-not-data-[state=collapsed]/sidebar:px-3.5'>
          {update && !closed && (
            <div className='group-data-[state=collapsed]/sidebar:hidden'>
              <UpdateAlert update={update} onClose={() => dismiss(update.version)} />
            </div>
          )}
          <Sidebar.Trigger />
        </Sidebar.Footer>
      )}
      {isMobile && update && !closed && (
        <div className='border-t border-kumo-line pt-2'>
          <UpdateAlert update={update} onClose={() => dismiss(update.version)} />
        </div>
      )}
    </Sidebar>
  );
}

function accessSummary(me: Caller) {
  const perms = me.permissions.map(permissionLabel);
  const zones = Object.keys(me.zones).length;
  const all = can(me, 'cluster_admin') && can(me, 'user_admin') && can(me, 'zone_admin');
  const writes = me.permissions.some((p) => p !== 'cluster_viewer') || Object.values(me.zones).some((l) => l !== 'view');
  const label = all ? 'Admin' : perms.length === 1 && !zones ? perms[0] : writes ? 'Limited access' : 'Read-only';
  return { label, writes };
}

const THEMES: { id: ThemePref; label: string; icon: ReactNode }[] = [
  { id: 'system', label: 'System', icon: <MonitorIcon /> },
  { id: 'light', label: 'Light', icon: <SunIcon /> },
  { id: 'dark', label: 'Dark', icon: <MoonIcon /> },
];

function UserMenu() {
  const { me, logout } = useSession();
  const nav = useNavigate();
  const access = accessSummary(me);
  const [theme, setTheme] = useState(themePref);
  const name = me.name.replace(/^token:/, '');
  return (
    <DropdownMenu>
      <DropdownMenu.Trigger
        render={
          <button
            type='button'
            aria-label={`Account menu, signed in as ${me.name}, ${name.slice(0, 2).toUpperCase()}`}
            className='grid size-8 cursor-pointer place-items-center rounded-full bg-kumo-recessed text-sm font-semibold text-kumo-default uppercase ring ring-kumo-line hover:bg-kumo-tint focus-visible:ring-2 focus-visible:ring-kumo-brand focus-visible:outline-none'
          >
            {name.slice(0, 2)}
          </button>
        }
      />
      <DropdownMenu.Content align='end' className='min-w-60'>
        <div className='px-2 py-1.5'>
          <div className='truncate font-medium'>{me.name}</div>
          <div className={`flex items-center gap-1 text-sm ${access.writes ? 'text-kumo-link' : 'text-kumo-subtle'}`}>
            {access.writes && <KeyIcon size={12} />}
            {access.label}
          </div>
        </div>
        <DropdownMenu.Separator />
        <DropdownMenu.Item icon={<UserIcon />} onClick={() => nav(ACCOUNT.to)}>
          Your account
        </DropdownMenu.Item>
        <DropdownMenu.Sub>
          <DropdownMenu.SubTrigger icon={THEMES.find((t) => t.id === theme)!.icon}>Theme</DropdownMenu.SubTrigger>
          <DropdownMenu.SubContent>
            <DropdownMenu.RadioGroup
              value={theme}
              onValueChange={(v: ThemePref) => {
                setThemePref(v);
                setTheme(v);
              }}
            >
              {THEMES.map((t) => (
                <DropdownMenu.RadioItem key={t.id} value={t.id} icon={t.icon} closeOnClick>
                  <span className='flex-1 pr-4'>{t.label}</span>
                  <DropdownMenu.RadioItemIndicator>
                    <CheckIcon size={14} />
                  </DropdownMenu.RadioItemIndicator>
                </DropdownMenu.RadioItem>
              ))}
            </DropdownMenu.RadioGroup>
          </DropdownMenu.SubContent>
        </DropdownMenu.Sub>
        <DropdownMenu.Separator />
        <DropdownMenu.Item icon={<SignOutIcon />} variant='danger' onClick={logout}>
          Sign out
        </DropdownMenu.Item>
      </DropdownMenu.Content>
    </DropdownMenu>
  );
}

function useServerVersion(enabled: boolean) {
  const { data } = useLoad(() => (enabled ? api.get<UpdateInfo>('/api/update') : Promise.resolve(null)), [enabled], 60000);
  const first = useRef<string | null>(null);
  useEffect(() => {
    if (!data) return;
    if (first.current === null) first.current = data.current;
    else if (first.current !== data.current) location.reload();
  }, [data]);
  return data;
}

function ZoneSwitcher({ zone, zones }: { zone: ZoneSummary; zones: ZoneSummary[] }) {
  const nav = useNavigate();
  const sub = useLocation().pathname.replace(/^\/zones\/[^/]+/, '');
  return (
    <div className='flex min-w-0 items-center gap-2'>
      <DropdownMenu>
        <DropdownMenu.Trigger
          render={
            <button
              type='button'
              className='flex h-9 min-w-0 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-lg max-md:ml-1 md:-ml-2 font-medium hover:bg-kumo-tint'
              aria-label={`Zone ${zone.name}, switch zone`}
            >
              <span className='truncate'>{zone.name}</span>
              <CaretUpDownIcon size={14} className='flex-none text-kumo-subtle' />
            </button>
          }
        />
        <DropdownMenu.Content align='start' className='max-h-96 min-w-64 overflow-y-auto'>
          {/* Base UI throws if a Label isn't inside a Group */}
          <DropdownMenu.Group>
            <DropdownMenu.Label>Switch zone</DropdownMenu.Label>
            {zones.map((z) => (
              <DropdownMenu.Item key={z.id} onClick={() => nav(`/zones/${z.id}${sub}`)}>
                <span className='flex flex-1 items-center justify-between gap-4'>
                  <span className='truncate'>{z.name}</span>
                  {z.id === zone.id && <CheckIcon size={14} aria-label='Current zone' />}
                </span>
              </DropdownMenu.Item>
            ))}
          </DropdownMenu.Group>
          <DropdownMenu.Separator />
          <DropdownMenu.Item icon={<GlobeHemisphereWestIcon />} onClick={() => nav('/zones')}>
            All zones
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu>
      <span className='max-sm:hidden'>
        <Badge variant='outline'>{zone.mode === 'override' ? 'Override' : zone.reverse ? 'Reverse' : 'Authoritative'}</Badge>
      </span>
    </div>
  );
}

function Breadcrumb() {
  const here = whereAmI(useLocation().pathname);
  if (!here) return null;
  return (
    <nav aria-label='Breadcrumb' className='flex min-w-0 items-center gap-1.5 text-kumo-subtle max-sm:hidden'>
      {here.section && (
        <>
          <span>{here.section}</span>
          <span aria-hidden>/</span>
        </>
      )}
      <span className='truncate font-medium text-kumo-default' aria-current='page'>
        {here.page.label}
      </span>
    </nav>
  );
}

function Topbar({ zone, zones, update }: { zone: ZoneSummary | null; zones: ZoneSummary[]; update: UpdateInfo | null | undefined }) {
  const { isMobile, openMobile, toggleSidebar } = useSidebar();
  return (
    <header className='sticky top-0 z-20 flex h-header flex-none items-center gap-2 border-b border-kumo-line bg-kumo-canvas px-4'>
      {isMobile && <Button variant='ghost' shape='square' icon={<ListIcon />} aria-label='Toggle sidebar navigation' aria-expanded={openMobile} aria-controls='main-nav' onClick={toggleSidebar} />}
      {zone ? <ZoneSwitcher zone={zone} zones={zones} /> : <Breadcrumb />}
      <span className='flex-1' />
      {update?.available && (
        <LinkButton href='/nodes' variant='ghost' className='text-kumo-warning' icon={<ArrowCircleUpIcon weight='fill' />} title='See the Nodes page'>
          <span className='max-md:sr-only'>Update available</span>
        </LinkButton>
      )}
      <LinkButton href={`${DOCS_URL}/intro`} external variant='ghost' icon={<BookOpenIcon />}>
        <span className='max-md:sr-only'>Docs</span>
      </LinkButton>
      <UserMenu />
    </header>
  );
}

function Footer({ version }: { version?: string }) {
  const links = [
    { href: `${DOCS_URL}/intro`, label: 'Documentation' },
    { href: `${REPO_URL}/releases`, label: 'Releases' },
    { href: `${REPO_URL}/issues`, label: 'Report an issue' },
    { href: REPO_URL, label: 'GitHub' },
  ];
  return (
    <footer className='flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-t border-kumo-line px-4 py-3 text-kumo-subtle md:px-8'>
      <nav aria-label='Footer' className='flex flex-wrap items-center'>
        {links.map((l, i) => (
          <a key={l.href} href={l.href} target='_blank' rel='noreferrer' className={`px-3 text-kumo-subtle hover:text-kumo-default ${i === 0 ? 'pl-0' : 'border-l border-kumo-line'}`}>
            {l.label}
          </a>
        ))}
      </nav>
      <span>WarrenDNS{version && ` v${version}`}</span>
    </footer>
  );
}

type Command = { id: string; title: string; hint?: string; to: string; icon: ReactNode };
type CommandGroup = { id: string; label: string; items: Command[] };

function QuickSearch({ open, setOpen, zones }: { open: boolean; setOpen: (v: boolean) => void; zones: ZoneSummary[] }) {
  const { me } = useSession();
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const groups = useMemo<CommandGroup[]>(() => {
    const pages: Command[] = [
      ...(OVERVIEW.need(me) ? [{ id: '/', title: 'Overview', to: '/', icon: <HouseIcon /> }] : []),
      ...NAV.flatMap((g) => g.items.filter((i) => i.need(me)).map((i) => ({ id: i.to, title: i.label, hint: g.title, to: i.to, icon: g.icon }))),
      { id: ACCOUNT.to, title: ACCOUNT.label, to: ACCOUNT.to, icon: <UserIcon /> },
    ];
    const zoneItems: Command[] = zones.map((z) => ({ id: `zone-${z.id}`, title: z.name, hint: `${z.records} records`, to: `/zones/${z.id}`, icon: <GlobeHemisphereWestIcon size={16} /> }));
    const ql = q.trim().toLowerCase();
    const match = (c: Command) => !ql || c.title.toLowerCase().includes(ql) || c.hint?.toLowerCase().includes(ql);
    return [
      { id: 'pages', label: 'Pages', items: pages.filter(match) },
      { id: 'zones', label: 'Zones', items: zoneItems.filter(match) },
    ].filter((g) => g.items.length);
  }, [me, zones, q]);
  const origin = useRef<HTMLElement | null>(null);
  const navigated = useRef(false);
  const wasOpen = useRef(open);
  useEffect(() => {
    if (open && !wasOpen.current) {
      origin.current = focusOrigin();
      navigated.current = false;
    } else if (!open && wasOpen.current && !navigated.current) restoreFocus(origin.current);
    wasOpen.current = open;
  }, [open]);
  const go = (c: Command) => {
    navigated.current = true;
    setOpen(false);
    setQ('');
    nav(c.to);
    focusPage();
  };
  return (
    <CommandPalette.Root
      open={open}
      onOpenChange={(v: boolean) => {
        setOpen(v);
        if (!v) setQ('');
      }}
      items={groups}
      value={q}
      onValueChange={setQ}
      itemToStringValue={(g: CommandGroup) => g.label}
      onSelect={(c: Command) => go(c)}
      getSelectableItems={(gs: CommandGroup[]) => gs.flatMap((g) => g.items)}
    >
      <Dialog.Title className='sr-only'>Quick search</Dialog.Title>
      <CommandPalette.Input placeholder='Search pages and zones…' aria-label='Search pages and zones' />
      <CommandPalette.List>
        <CommandPalette.Results>
          {(g: CommandGroup) => (
            <CommandPalette.Group key={g.id} items={g.items}>
              <CommandPalette.GroupLabel>{g.label}</CommandPalette.GroupLabel>
              <CommandPalette.Items>
                {(c: Command) => (
                  <CommandPalette.Item key={c.id} value={c} onClick={() => go(c)}>
                    <span className='flex w-full items-center gap-3'>
                      <span className='text-kumo-subtle [&>svg]:size-4'>{c.icon}</span>
                      <span className='flex-1'>{c.title}</span>
                      {c.hint && <span className='text-sm text-kumo-subtle'>{c.hint}</span>}
                    </span>
                  </CommandPalette.Item>
                )}
              </CommandPalette.Items>
            </CommandPalette.Group>
          )}
        </CommandPalette.Results>
        <CommandPalette.Empty>Nothing found</CommandPalette.Empty>
      </CommandPalette.List>
    </CommandPalette.Root>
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

function gated(to: string, el: ReactNode) {
  return <Gate to={to}>{el}</Gate>;
}

// kumo only reports desktop changes here, phone drawer has its own state
const SIDEBAR_KEY = 'warren.sidebar';
const sidebarOpen = () => localStorage.getItem(SIDEBAR_KEY) !== 'collapsed';
const saveSidebarOpen = (open: boolean) => localStorage.setItem(SIDEBAR_KEY, open ? 'expanded' : 'collapsed');

function Shell() {
  const { me } = useSession();
  const loc = useLocation();
  const [searching, setSearching] = useState(false);
  const zoneId = zoneIdOf(loc.pathname);
  const zones = useZones(seesZones(me), zoneId ?? '');
  const zone = (zoneId && zones.find((z) => z.id === zoneId)) || null;
  const update = useServerVersion(viewer(me));

  useEffect(() => {
    const here = whereAmI(loc.pathname);
    document.title = zone ? `${zone.name} · WarrenDNS` : here ? `${here.page.label} · WarrenDNS` : 'WarrenDNS';
  }, [loc.pathname, zone]);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearching((s) => !s);
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);

  return (
    <Sidebar.Provider defaultOpen={sidebarOpen()} onOpenChange={saveSidebarOpen} collapsible='icon' className='[--sidebar-active-bg:var(--color-kumo-recessed)] [--sidebar-bg:var(--color-kumo-canvas)]'>
      <AppSidebar zone={zone} onSearch={() => setSearching(true)} />
      <div className='flex min-h-screen min-w-0 flex-1 flex-col bg-kumo-canvas'>
        <Topbar zone={zone} zones={zones} update={update} />
        <main tabIndex={-1} className='grid grow grid-cols-[var(--g)_minmax(0,1fr)_var(--g)] pt-8 pb-6 outline-none [--g:16px] *:col-start-2 md:[--g:32px]'>
          <ErrorBoundary inline resetKey={loc.pathname}>
            <Routes>
              <Route path='/' element={<Home />} />
              <Route path='/zones' element={gated('/zones', <Zones />)} />
              <Route path='/zones/:id/*' element={gated('/zones', <ZoneDetail />)} />
              <Route path='/forwarders' element={gated('/forwarders', <Forwarders />)} />
              <Route path='/upstreams' element={gated('/upstreams', <Upstreams />)} />
              <Route path='/blocklists' element={gated('/blocklists', <Blocklists />)} />
              <Route path='/rules' element={gated('/rules', <Rules />)} />
              <Route path='/clients' element={gated('/clients', <ClientRules />)} />
              <Route path='/querylog' element={gated('/querylog', <QueryLog />)} />
              <Route path='/lookup' element={gated('/lookup', <Lookup />)} />
              <Route path='/nodes' element={gated('/nodes', <Nodes />)} />
              <Route path='/nodes/join/:id' element={gated('/nodes', <JoinApprove />)} />
              <Route path='/tls' element={gated('/tls', <TlsPage />)} />
              <Route path='/settings' element={gated('/settings', <SettingsPage />)} />
              <Route path='/access' element={gated('/access', <Access />)} />
              <Route path='/audit' element={gated('/audit', <Audit />)} />
              <Route path='/account' element={<Account />} />
              <Route path='/backup' element={gated('/backup', <Backup />)} />
              <Route path='/login' element={<Navigate to={safeNext(new URLSearchParams(loc.search).get('next'))} replace />} />
              <Route
                path='*'
                element={
                  <Page title='Not found'>
                    <div className='rounded-lg bg-kumo-base shadow-xs ring ring-kumo-line'>
                      <Empty icon={<CaretDownIcon />} title='This page does not exist' />
                    </div>
                  </Page>
                }
              />
            </Routes>
          </ErrorBoundary>
        </main>
        <Footer version={update?.current ?? APP_VERSION} />
      </div>
      <QuickSearch open={searching} setOpen={setSearching} zones={zones} />
    </Sidebar.Provider>
  );
}

function Console() {
  const [me, setMe] = useState<Caller | null | undefined>(undefined);
  const nav = useNavigate();
  const loc = useLocation();
  // anchors don't exist until the page has loaded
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
      <Shell />
    </SessionContext.Provider>
  );
}
