// same as src/perms.rs
export type Permission = 'cluster_admin' | 'cluster_viewer' | 'user_admin' | 'zone_admin';
export type ZoneLevel = 'view' | 'edit' | 'manage';

export const PERMISSIONS: { id: Permission; label: string; hint: string }[] = [
  { id: 'cluster_admin', label: 'Cluster admin', hint: 'Change settings, filtering, forwarding, TLS, nodes and backups. Includes Cluster viewer.' },
  { id: 'cluster_viewer', label: 'Cluster viewer', hint: 'See everything but users, the query log included, and view every zone.' },
  { id: 'user_admin', label: 'User admin', hint: 'Manage users, API tokens, groups and single sign-on.' },
  { id: 'zone_admin', label: 'Zone admin', hint: 'Create zones and manage every zone.' },
];

export const ZONE_LEVELS: { id: ZoneLevel; label: string; hint: string }[] = [
  { id: 'view', label: 'View', hint: 'See the zone and its records' },
  { id: 'edit', label: 'Edit', hint: 'Add, change and delete records, import' },
  { id: 'manage', label: 'Manage', hint: "Change the zone's settings and delete it too" },
];

export const permissionLabel = (p: Permission) => PERMISSIONS.find((x) => x.id === p)?.label ?? p;
export const zoneLevelLabel = (l: ZoneLevel) => ZONE_LEVELS.find((x) => x.id === l)?.label ?? l;

export interface Caller {
  name: string;
  via: string;
  permissions: Permission[];
  // zone id -> level from the caller's groups
  zones: Record<string, ZoneLevel>;
}

// same rules as Perms in src/perms.rs
export function can(me: Caller, p: Permission) {
  return me.permissions.includes(p) || (p === 'cluster_viewer' && me.permissions.includes('cluster_admin'));
}

const rank = (l: ZoneLevel | null) => (l ? ZONE_LEVELS.findIndex((x) => x.id === l) : -1);

export function zoneLevel(me: Caller, id: string): ZoneLevel | null {
  if (can(me, 'zone_admin')) return 'manage';
  const fromGroups = me.zones[id] ?? null;
  if (can(me, 'cluster_viewer')) return fromGroups ?? 'view';
  return fromGroups;
}

export function atLeast(l: ZoneLevel | null, need: ZoneLevel) {
  return rank(l) >= rank(need);
}

// zones page: anyone who sees at least one zone, or could create one
export function seesZones(me: Caller) {
  return can(me, 'cluster_viewer') || can(me, 'zone_admin') || Object.keys(me.zones).length > 0;
}

export interface AuthConfig {
  oidc: boolean;
  provider_name: string;
  local_login: boolean;
}

export interface OidcSettings {
  enabled: boolean;
  provider_name: string;
  issuer: string;
  client_id: string;
  redirect_url: string;
  groups_claim: string;
  // identity-provider groups that grant each permission
  permission_groups: Partial<Record<Permission, string[]>>;
  everyone_viewer: boolean;
  local_login: boolean;
}

export interface OidcInfo extends OidcSettings {
  client_secret_set: boolean;
  local_login_forced: boolean;
  suggested_redirect_url: string;
}

export interface Settings {
  allowed_networks: string[];
  blocking_enabled: boolean;
  blocking_paused_until: string | null;
  block_mode: 'null' | 'nxdomain';
  blocked_ttl: number;
  cache_size: number;
  forwarder_negative_ttl: number;
  rate_limit_qps: number;
  rate_limit_burst: number;
  blocklist_refresh_hours: number;
  upstream_timeout_ms: number;
  dnssec: boolean;
  default_ttl: number;
  listeners: Listeners;
  host_listeners: Record<string, Listeners>;
  // old shared cert, until every host has its own
  tls_certificate: CertInfo | null;
  web_certificate: boolean;
  web_url: string;
  telemetry: boolean;
}

export interface TelemetryInfo {
  setting: boolean;
  env_off: boolean;
  enabled: boolean;
  status: { last_sent: string | null; last_error: string | null };
  host: string;
  events: unknown[];
}

export interface CertInfo {
  fingerprint: string;
  names: string[];
  issuer: string;
  not_before: string;
  not_after: string;
  source: 'acme' | 'upload';
}

export interface DotStatus {
  listening: string[];
  fingerprint: string | null;
  error: string | null;
}

export type NodeWeb = 'redirect' | 'warn' | 'off';

export interface Listeners {
  dns: boolean;
  dot: boolean;
  web: NodeWeb;
}

export interface ServingStatus {
  listening: string[];
  error: string | null;
}

export interface HostListeners {
  // false: removed or not joined yet
  online: boolean;
  name: string;
  role: string;
  own: Listeners | null;
  effective: Listeners;
  dns: ServingStatus | null;
  dot: DotStatus | null;
}

export interface ListenersInfo {
  default: Listeners;
  hosts: HostListeners[];
}

export interface AcmeHostStatus {
  running: boolean;
  last_attempt: string | null;
  last_error: string | null;
  last_success: string | null;
  waiting: string | null;
}

export interface HostCertInfo {
  name: string;
  role: string;
  online: boolean;
  names: string[];
  own_names: string[];
  certificate: CertInfo | null;
  csr: { names: string[]; spki: string } | null;
  // null = self-signed
  serving: string | null;
  acme: AcmeHostStatus | null;
}

export interface TlsNames {
  shared: string[];
  hosts: Record<string, string[]>;
}

export interface TlsInfo {
  listen: string[];
  web: { enabled: boolean; url: string; controller_file: boolean };
  legacy: CertInfo | null;
  names: TlsNames;
  acme: {
    enabled: boolean;
    email: string;
    staging: boolean;
    short_lived: boolean;
    token_set: boolean;
    hosts: Record<string, AcmeHostStatus>;
    revocations: { host: string; fingerprint: string; reason: string; queued_at: string; last_error: string | null; attempts: number; next_attempt: string | null; gave_up: boolean }[];
  };
  hosts: HostListeners[];
  certificates: HostCertInfo[];
}

export interface ZoneSummary {
  id: string;
  name: string;
  comment: string;
  records: number;
  serial: number;
  reverse: boolean;
  mode: ZoneMode;
  updated_at: string;
}

// override: only the names/types we have records for, rest goes upstream
export type ZoneMode = 'authoritative' | 'override';

export interface DnsRecord {
  id: string;
  name: string;
  type: string;
  ttl: number;
  content: string;
  priority: number;
  weight: number;
  port: number;
  flags: number;
  tag: string;
  no_ptr: boolean;
  comment: string;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface Zone {
  id: string;
  name: string;
  comment: string;
  primary_ns: string;
  admin_email: string;
  serial: number;
  refresh: number;
  retry: number;
  expire: number;
  minimum_ttl: number;
  mode: ZoneMode;
  records: DnsRecord[];
  created_at: string;
  updated_at: string;
}

export interface Forwarder {
  id: string;
  domain: string;
  servers: string[];
  enabled: boolean;
  comment: string;
}

export interface Upstream {
  id: string;
  name: string;
  protocol: 'udp' | 'tcp' | 'tls' | 'https';
  address: string;
  server_name: string;
  priority: number;
  enabled: boolean;
}

export interface Blocklist {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
}

export interface ListStatus {
  id: string;
  name: string;
  rules: number;
  updated_at: string | null;
  error: string | null;
}

export interface Rule {
  id: string;
  action: 'allow' | 'block';
  pattern: string;
  enabled: boolean;
  comment: string;
}

export interface ClientRule {
  id: string;
  name: string;
  match: string;
  blocking_enabled: boolean;
  blocklists: string[];
  paused_until: string | null;
  comment: string;
}

export interface LogEntry {
  time: string;
  node: string;
  client: string;
  name: string;
  type: string;
  status: string;
  rcode: string;
  answer: string;
  reason: string;
  upstream: string;
  duration_us: number;
}

export interface Bucket {
  minute: number;
  total: number;
  blocked: number;
  cached: number;
  local: number;
  forwarded: number;
  upstream: number;
  errors: number;
}

export interface UpstreamStatus {
  name: string;
  queries: number;
  errors: number;
  latency_ms: number;
  up: boolean;
}

export interface Stats {
  hours: number;
  series: Bucket[];
  total: number;
  blocked: number;
  block_rate: number;
  cache_hit_rate: number;
  qps: number;
  top_clients: [string, number][];
  top_domains: [string, number][];
  top_blocked: [string, number][];
  upstreams: UpstreamStatus[];
  zones: number;
  records: number;
  blocklist_rules: number;
  blocking_enabled: boolean;
  blocking_paused_until: string | null;
  nodes_total: number;
  nodes_online: number;
}

export interface NodeInfo {
  name: string;
  role: string;
  address: string;
  software_version: string;
  config_version: number;
  started_at: string | null;
  last_seen: string | null;
  total_queries: number;
  qps: number;
  cache_entries: number;
  blocklists: ListStatus[];
  upstreams: UpstreamStatus[];
  sync_error: string | null;
  online: boolean;
  in_sync: boolean;
  fingerprint: string | null;
  code: string | null;
  update?: UpdateStatus | null;
  system?: SystemInfo | null;
}

export interface SystemInfo {
  os_name: string;
  os_version: string;
  kernel: string;
  arch: string;
  cpus: number;
  memory_bytes: number;
  uptime_secs: number;
  install: 'package' | 'docker' | 'binary' | 'manual' | string;
}

export type UpdateMethod = 'apt' | 'dnf' | 'binary' | 'docker' | 'manual';

export interface UpdateStatus {
  method: UpdateMethod;
  blocked: string | null;
  state: { phase: 'idle' | 'running' | 'failed'; version: string | null; error: string | null; since: string | null };
}

export interface UpdateInfo {
  current: string;
  available: boolean;
  target_version: string;
  check: {
    enabled: boolean;
    latest: { version: string; url: string; published_at: string | null } | null;
    checked_at: string | null;
    error: string | null;
  };
  local: UpdateStatus;
}

export function compareVersions(a: string, b: string): number {
  const split = (v: string) => {
    const [main, pre] = v.replace(/^v/, '').split('-', 2);
    return { main: main.split('.').map(Number), pre: pre ? pre.split('.') : [] };
  };
  const x = split(a);
  const y = split(b);
  for (let i = 0; i < 3; i++) if ((x.main[i] ?? 0) !== (y.main[i] ?? 0)) return (x.main[i] ?? 0) - (y.main[i] ?? 0);
  if (!x.pre.length || !y.pre.length) return y.pre.length - x.pre.length;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) return Number(p) - Number(q);
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

export const UPDATE_METHODS: Record<UpdateMethod, string> = {
  apt: 'apt package',
  dnf: 'dnf package',
  binary: 'standalone binary',
  docker: 'Docker',
  manual: 'manual install',
};

export interface JoinRequest {
  id: string;
  name: string;
  fingerprint: string;
  code: string;
  address: string;
  requested_at: string;
  status: 'pending' | 'approved' | 'rejected';
  // member with this name already exists, approving replaces it
  replaces?: string;
}

// certs from the admin's own CA that a removed node still has the key for
export interface RevokeAtCa {
  fingerprint: string;
  names: string[];
  issuer: string;
  shared: boolean;
}

export function revokeAtCaMessage(node: string, c: RevokeAtCa): string {
  const what = c.shared ? 'the old shared certificate' : `the certificate of ${node}`;
  return `${node} still has the key of ${what} (${c.names.join(', ')}, ${c.issuer}, SHA-256 ${c.fingerprint.slice(0, 16)}…). It came from your own CA: revoke it there.`;
}

export interface NodesResponse {
  config_version: number;
  name: string;
  fingerprint: string;
  code: string;
  target_version: string;
  nodes: NodeInfo[];
  pending: JoinRequest[];
  join_token_source?: string | null;
}

export interface Joining {
  name: string;
  controller_url: string;
  controller_name: string;
  controller_code: string;
  approve_url: string;
  status: 'pending' | 'approved' | 'rejected' | 'expired';
  error: string | null;
}

export interface SetupInfo {
  setup: boolean;
  role?: 'controller' | 'node';
  controller_url?: string;
  name?: string;
  code?: string;
  fingerprint?: string;
  joining?: Joining | null;
}

export interface LookupResult {
  name: string;
  type: string;
  client: string;
  status: string;
  rcode: string;
  authoritative: boolean;
  authentic_data: boolean;
  steps: { stage: string; detail: string }[];
  answers: { name: string; type: string; ttl: number; data: string }[];
  authority: { name: string; type: string; ttl: number; data: string }[];
}

export interface AuditEntry {
  time: string;
  user: string;
  action: string;
  object: string;
  name: string;
  before: unknown;
  after: unknown;
}

export interface ApiTokenInfo {
  id: string;
  name: string;
  permissions: Permission[];
  // group ids
  groups: string[];
  created_at: string;
  last_used: string | null;
}

export interface UserInfo {
  username: string;
  permissions: Permission[];
  // group ids
  groups: string[];
  created_at: string | null;
}

export interface Group {
  id: string;
  name: string;
  description: string;
  // identity-provider groups whose members are in this group
  sso_groups: string[];
  zones: Record<string, ZoneLevel>;
  // usernames
  users: string[];
  // token ids
  tokens: string[];
  created_at: string;
}

// same as MIN_PASSWORD in src/auth.rs
export const MIN_PASSWORD = 10;

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

let onUnauthorized: () => void = () => {};
export function setUnauthorizedHandler(fn: () => void) {
  onUnauthorized = fn;
}

async function request<T>(method: string, path: string, body?: unknown, raw = false): Promise<T> {
  const headers: Record<string, string> = { 'X-Requested-With': 'warrendns' };
  let payload: BodyInit | undefined;
  if (body !== undefined) {
    if (typeof body === 'string') {
      headers['Content-Type'] = 'text/plain';
      payload = body;
    } else {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
  }
  const res = await fetch(path, { method, headers, body: payload, credentials: 'same-origin' });
  if (res.status === 401 && !path.startsWith('/api/auth/')) {
    onUnauthorized();
  }
  if (!res.ok) {
    let msg = '';
    try {
      const text = (await res.text()).trim();
      try {
        const j = JSON.parse(text);
        msg = typeof j?.error === 'string' ? j.error : text;
      } catch {
        msg = text.startsWith('<') ? '' : text;
      }
    } catch {
      /* no body */
    }
    if (!msg) msg = res.statusText || `Request failed (HTTP ${res.status})`;
    throw new ApiError(res.status, msg.length > 500 ? `${msg.slice(0, 500)}…` : msg);
  }
  if (res.status === 204 || res.status === 202 || res.status === 201) return undefined as T;
  return (raw ? res.text() : res.json()) as Promise<T>;
}

export const api = {
  get: <T>(p: string) => request<T>('GET', p),
  text: (p: string) => request<string>('GET', p, undefined, true),
  post: <T>(p: string, b?: unknown) => request<T>('POST', p, b ?? {}),
  put: <T>(p: string, b: unknown) => request<T>('PUT', p, b),
  patch: <T>(p: string, b: unknown) => request<T>('PATCH', p, b),
  del: <T = void>(p: string) => request<T>('DELETE', p),
};

export async function download(path: string, fallbackName: string) {
  const res = await fetch(path, { credentials: 'same-origin' });
  if (!res.ok) throw new ApiError(res.status, res.statusText);
  const cd = res.headers.get('content-disposition') ?? '';
  const name = /filename="([^"]+)"/.exec(cd)?.[1] ?? fallbackName;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export const TTL_OPTIONS: [number, string][] = [
  [0, 'Auto'],
  [60, '1 min'],
  [120, '2 min'],
  [300, '5 min'],
  [600, '10 min'],
  [900, '15 min'],
  [1800, '30 min'],
  [3600, '1 hr'],
  [7200, '2 hr'],
  [18000, '5 hr'],
  [43200, '12 hr'],
  [86400, '1 day'],
];

export function ttlLabel(ttl: number): string {
  return TTL_OPTIONS.find(([v]) => v === ttl)?.[1] ?? `${ttl}s`;
}

export function fmtNumber(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`;
  if (n >= 1e4) return `${(n / 1e3).toFixed(n >= 1e5 ? 0 : 1)}k`;
  return n.toLocaleString();
}

export function fmtPercent(x: number): string {
  return `${(x * 100).toFixed(x > 0 && x < 0.1 ? 1 : 0)}%`;
}

export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return 'never';
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 5) return 'just now';
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export function nodeOutdated(n: NodeInfo, target: string): boolean {
  return !!n.software_version && compareVersions(target, n.software_version) > 0;
}

export function nodeUpdatable(n: NodeInfo): boolean {
  return !!n.update && !n.update.blocked && n.update.state.phase !== 'running';
}

export const DOCS_URL = 'https://docs.warrendns.net/docs';

export function updateDocsUrl(n: NodeInfo): string {
  const section: Partial<Record<UpdateMethod, string>> = { apt: 'packages', dnf: 'packages', binary: 'standalone-binary', docker: 'docker' };
  const s = n.update && section[n.update.method];
  return `${DOCS_URL}/updates${s ? `#${s}` : ''}`;
}
