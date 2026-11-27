import { useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Badge, Button, LinkButton, Select, Table } from '@cloudflare/kumo';
import { ArrowCircleUpIcon, ArrowClockwiseIcon, ArrowSquareOutIcon, CaretRightIcon, CheckCircleIcon, CopyIcon, HardDrivesIcon, TrashIcon, WarningCircleIcon } from '@phosphor-icons/react';
import {
  api,
  nodeOutdated,
  nodeUpdatable,
  revokeAtCaMessage,
  timeAgo,
  UPDATE_METHODS,
  updateDocsUrl,
  type JoinRequest,
  type Listeners,
  type ListenersInfo,
  type NodeWeb,
  type NodeInfo,
  type NodesResponse,
  type RevokeAtCa,
  type ServingStatus,
  type UpdateInfo,
} from '../api';
import { Card, Confirm, Dash, Empty, LoadState, Modal, Notice, Page, SaveFooter, TableBox, Toggle, errMsg, sentence, useCan, useLoad, useToast, BoxStrip } from '../components/ui';

function fmtUptime(secs: number): string {
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  if (d > 0) return `${d}d ${h}h`;
  return `${h}h ${Math.floor((secs % 3600) / 60)}m`;
}

function Health({ n }: { n: NodeInfo }) {
  if (!n.last_seen)
    return (
      <Badge variant='warning' appearance='dot'>
        Never connected
      </Badge>
    );
  if (!n.online)
    return (
      <Badge variant='error' appearance='dot'>
        Offline
      </Badge>
    );
  if (!n.in_sync)
    return (
      <Badge variant='warning' appearance='dot'>
        Syncing
      </Badge>
    );
  return (
    <Badge variant='success' appearance='dot'>
      Healthy
    </Badge>
  );
}

function ControllerBadge() {
  return <Badge variant='secondary'>Controller</Badge>;
}

function VersionBadge({ n, target }: { n: NodeInfo; target: string }) {
  const u = n.update;
  if (u?.state.phase === 'running')
    return (
      <Badge variant='info' icon={<ArrowClockwiseIcon className='animate-spin' />}>
        Updating
      </Badge>
    );
  if (u?.state.phase === 'failed')
    return (
      <Badge variant='error' icon={<WarningCircleIcon />}>
        Update failed
      </Badge>
    );
  if (nodeOutdated(n, target))
    return (
      <Badge variant='warning' icon={<ArrowCircleUpIcon />}>
        v{target} available
      </Badge>
    );
  return (
    <Badge variant='success' icon={<CheckCircleIcon />}>
      Latest
    </Badge>
  );
}

function manualUpdateReason(n: NodeInfo): string | null {
  if (!n.update) return "This version can't update itself, update it by hand.";
  if (n.update.blocked) return `${sentence(UPDATE_METHODS[n.update.method])}: ${n.update.blocked}`;
  return null;
}

function updateDisabledReason(n: NodeInfo): string | null {
  if (n.update?.state.phase === 'running') return `Already updating to v${n.update.state.version}`;
  return manualUpdateReason(n);
}

function UpdateButton({ n, target, onUpdate, icon }: { n: NodeInfo; target: string; onUpdate: () => void; icon?: boolean }) {
  const why = updateDisabledReason(n);
  // disabled buttons get no pointer events, wrapper takes the hover
  return (
    <span className={`inline-flex ${why ? 'cursor-not-allowed' : ''}`} title={why ?? (icon ? `Update to v${target}` : undefined)}>
      {icon ? (
        <Button
          variant='ghost'
          size='sm'
          shape='square'
          className='disabled:pointer-events-none'
          icon={<ArrowCircleUpIcon />}
          aria-label={`Update ${n.name} to v${target}${why ? `, ${why}` : ''}`}
          disabled={!!why}
          onClick={onUpdate}
        />
      ) : (
        <Button variant='primary' className='disabled:pointer-events-none' icon={<ArrowCircleUpIcon />} disabled={!!why} onClick={onUpdate}>
          Update to v{target}
        </Button>
      )}
    </span>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className='text-sm text-kumo-subtle'>{label}</dt>
      <dd className='m-0 min-w-0 wrap-break-word'>{children}</dd>
    </>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className='border-t border-kumo-hairline pt-4 first:border-t-0 first:pt-0'>
      <h3 className='mb-3 text-base font-medium'>{title}</h3>
      <dl className='m-0 grid grid-cols-[150px_1fr] items-baseline gap-x-4 gap-y-2 max-sm:grid-cols-1 max-sm:gap-y-1 max-sm:[&_dd]:mb-2'>{children}</dl>
    </section>
  );
}

function NodeDetails({ n, data, admin, onClose, onUpdate, onRemove }: { n: NodeInfo; data: NodesResponse; admin: boolean; onClose: () => void; onUpdate: () => void; onRemove: () => void }) {
  const u = n.update;
  const target = data.target_version;
  const outdated = nodeOutdated(n, target);
  const s = n.system;
  const rules = n.blocklists.reduce((sum, b) => sum + b.rules, 0);
  return (
    <Modal
      wide
      title={
        <span className='inline-flex items-center gap-2.5'>
          {n.name} {n.role === 'controller' && <ControllerBadge />}
        </span>
      }
      onClose={onClose}
      footer={
        admin &&
        (n.role !== 'controller' || outdated) && (
          <>
            {n.role !== 'controller' && (
              <Button variant='secondary-destructive' className='mr-auto' icon={<TrashIcon />} onClick={onRemove}>
                Remove from cluster
              </Button>
            )}
            {outdated && manualUpdateReason(n) && (
              <LinkButton href={updateDocsUrl(n)} external variant='secondary' icon={<ArrowSquareOutIcon />}>
                Update instructions
              </LinkButton>
            )}
            {outdated && <UpdateButton n={n} target={target} onUpdate={onUpdate} />}
          </>
        )
      }
    >
      <Section title='Status'>
        <Field label='Health'>
          <Health n={n} />
        </Field>
        {n.sync_error && (
          <Field label='Sync error'>
            <span className='text-kumo-danger'>{n.sync_error}</span>
          </Field>
        )}
        <Field label='Address'>{n.address ? <span className='font-mono text-sm'>{n.address}</span> : <Dash />}</Field>
        <Field label='Last contact'>{n.last_seen ? `${timeAgo(n.last_seen)} (${new Date(n.last_seen).toLocaleString()})` : 'Never'}</Field>
        {n.started_at && <Field label='Running since'>{new Date(n.started_at).toLocaleString()}</Field>}
        <Field label='Certificate'>
          {n.fingerprint ? (
            <span className='font-mono text-xs wrap-anywhere'>
              <span className='font-sans text-sm text-kumo-subtle'>SHA-256 </span>
              {n.fingerprint}
            </span>
          ) : (
            <Dash />
          )}
          {n.code && (
            <div className='mt-1 text-sm text-kumo-subtle'>
              Code <span className='font-mono text-kumo-default'>{n.code}</span>
            </div>
          )}
        </Field>
      </Section>

      <Section title='Software'>
        <Field label='Version'>
          {n.software_version ? (
            <span className='inline-flex flex-wrap items-center gap-2'>
              <span className='font-mono text-sm'>v{n.software_version}</span>
              <VersionBadge n={n} target={target} />
            </span>
          ) : (
            <Dash />
          )}
        </Field>
        {u && <Field label='Installed as'>{sentence(UPDATE_METHODS[u.method])}</Field>}
        {u?.state.phase === 'running' && <Field label='Update'>Updating to v{u.state.version}, restarts when done</Field>}
        {u?.state.phase === 'failed' && (
          <Field label='Last update'>
            <span className='text-kumo-danger'>
              Update to v{u.state.version} failed: {u.state.error}
            </span>
          </Field>
        )}
        {outdated && manualUpdateReason(n) && (
          <Field label='Update'>
            {manualUpdateReason(n)}{' '}
            <a href={updateDocsUrl(n)} target='_blank' rel='noreferrer' className='inline-flex items-center gap-1 whitespace-nowrap'>
              How to update <ArrowSquareOutIcon size={12} />
            </a>
          </Field>
        )}
      </Section>

      {s && (
        <Section title='System'>
          <Field label='Operating system'>{[s.os_name, s.os_version].filter(Boolean).join(' ') || <Dash />}</Field>
          {s.kernel && <Field label='Kernel'>{s.kernel}</Field>}
          <Field label='Hardware'>
            {[s.arch, s.cpus > 0 && `${s.cpus} CPU${s.cpus === 1 ? '' : 's'}`, s.memory_bytes > 0 && `${(s.memory_bytes / 1024 ** 3).toFixed(1)} GB memory`].filter(Boolean).join(' · ')}
          </Field>
          {s.uptime_secs > 0 && <Field label='Host uptime'>{fmtUptime(s.uptime_secs)}</Field>}
        </Section>
      )}

      <Section title='DNS'>
        <Field label='Configuration'>
          {n.last_seen ? `v${n.config_version}` : <Dash />}
          {n.last_seen && <span className='text-kumo-subtle'>{n.config_version === data.config_version ? ', in sync' : `, controller is at v${data.config_version}`}</span>}
        </Field>
        <Field label='Queries/s'>{n.qps}</Field>
        <Field label='Total queries'>{n.total_queries.toLocaleString()}</Field>
        <Field label='Cache entries'>{n.cache_entries.toLocaleString()}</Field>
        <Field label='List rules'>
          {rules.toLocaleString()}
          {n.blocklists.length > 0 && (
            <ul className='mt-1 grid gap-0.5 pl-0 text-sm text-kumo-subtle'>
              {n.blocklists.map((b) => (
                <li key={b.id || b.name} className='list-none'>
                  {b.name}: {b.rules.toLocaleString()}
                  {b.error && <span className='text-kumo-danger'> ({b.error})</span>}
                </li>
              ))}
            </ul>
          )}
        </Field>
        {n.upstreams.length > 0 && (
          <Field label='Upstreams'>
            <ul className='grid gap-1 pl-0'>
              {n.upstreams.map((up) => (
                <li key={up.name} className='flex list-none flex-wrap items-center gap-1.5'>
                  <Badge variant={up.up ? 'success' : 'error'} appearance='dot'>
                    <span className='font-mono'>{up.name}</span>
                  </Badge>
                  <span className='text-sm text-kumo-subtle'>
                    {up.up ? `${up.latency_ms} ms` : 'unreachable'} · {up.errors} errors
                  </span>
                </li>
              ))}
            </ul>
          </Field>
        )}
      </Section>
    </Modal>
  );
}

function Serving({ on, s, online }: { on: boolean; s: ServingStatus | null | undefined; online: boolean }) {
  if (!online) return <span className='text-kumo-subtle'>Not reporting</span>;
  if (!s) return on ? <span className='text-kumo-subtle'>Needs an update</span> : <Dash />;
  if (s.error) return <span className='text-kumo-danger'>{sentence(s.error)}</span>;
  if (!on) return <span className='text-kumo-subtle'>Off</span>;
  return s.listening.length ? <span className='font-mono'>{s.listening.join(', ')}</span> : <span className='text-kumo-subtle'>Starting…</span>;
}

type Draft = { default: Listeners; hosts: Record<string, Listeners> };

const WEB_PORT_ITEMS = [
  { value: 'redirect', label: 'Redirect to controller' },
  { value: 'warn', label: 'Notice, then redirect' },
  { value: 'off', label: 'Off (port closed)' },
];

function ProtocolsCard({ admin }: { admin: boolean }) {
  const { data, error, reload } = useLoad(() => api.get<ListenersInfo>('/api/listeners'), [], 5000);
  const toast = useToast();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  if (!data)
    return error ? (
      <Card id='protocols' title='Protocols & web port' docs='guides/nodes-and-protocols'>
        <LoadState error={error} retry={reload} what='the protocol settings' />
      </Card>
    ) : null;
  const saved: Draft = { default: data.default, hosts: Object.fromEntries(data.hosts.filter((h) => h.own).map((h) => [h.name, h.own!])) };
  const d = draft ?? saved;
  const dirty = draft !== null && JSON.stringify(draft) !== JSON.stringify(saved);
  const of = (name: string) => d.hosts[name] ?? d.default;
  const setHost = (name: string, p: Partial<Listeners>) => setDraft({ ...d, hosts: { ...d.hosts, [name]: { ...of(name), ...p } } });
  const setDefault = (p: Partial<Listeners>) => setDraft({ ...d, default: { ...d.default, ...p } });
  const reset = (name: string) => {
    const hosts = { ...d.hosts };
    delete hosts[name];
    setDraft({ ...d, hosts });
  };
  const nothing = data.hosts.filter((h) => {
    const l = of(h.name);
    return !l.dns && !l.dot;
  });
  const save = async () => {
    setBusy(true);
    try {
      await api.put('/api/listeners', d);
      toast('Saved, the hosts switch within seconds');
      setDraft(null);
      reload();
    } catch (e) {
      toast(errMsg(e), true);
    } finally {
      setBusy(false);
    }
  };
  const dnsToggle = (who: string, l: Listeners, set: (p: Partial<Listeners>) => void, label?: ReactNode) => (
    <Toggle checked={l.dns} disabled={!admin} label={label} ariaLabel={`Plain DNS, ${who}`} onChange={(v) => set({ dns: v })} />
  );
  const dotToggle = (who: string, l: Listeners, set: (p: Partial<Listeners>) => void, label?: ReactNode) => (
    <Toggle checked={l.dot} disabled={!admin} label={label} ariaLabel={`DNS over TLS, ${who}`} onChange={(v) => set({ dot: v })} />
  );
  const webPort = (who: string, l: Listeners, set: (p: Partial<Listeners>) => void, controller: boolean, className: string) =>
    controller ? (
      <span className='text-sm text-kumo-subtle'>Web interface</span>
    ) : (
      <Select aria-label={`Web port, ${who}`} className={className} disabled={!admin} value={l.web} onValueChange={(v: string | null) => v && set({ web: v as NodeWeb })} items={WEB_PORT_ITEMS} />
    );
  const resetButton = (name: string) =>
    admin &&
    !!d.hosts[name] && (
      <Button size='sm' onClick={() => reset(name)}>
        Use default
      </Button>
    );
  return (
    <Card
      id='protocols'
      flush
      title='Protocols & web port'
      docs='guides/nodes-and-protocols'
      sub={
        <>
          Which hosts answer plain DNS (port 53) and DNS over TLS (port 853, uses each host's <Link to='/tls'>TLS certificate</Link>), and what browsers get on a node's web port. Hosts apply changes within
          seconds of saving.
        </>
      }
      footer={admin && <SaveFooter dirty={dirty} busy={busy} onSave={save} onDiscard={() => setDraft(null)} />}
    >
      {nothing.length > 0 && (
        <div className='px-4 pb-4'>
          <Notice warn>{nothing.map((h) => h.name).join(', ')} would answer no DNS at all.</Notice>
        </div>
      )}

      <div className='flex flex-col gap-2 border-t border-kumo-fill p-2 md:hidden'>
        <div className='flex flex-col gap-3 rounded-lg p-3 ring ring-kumo-line'>
          <span className='flex flex-col gap-0.5'>
            <span className='font-medium'>Default</span>
            <span className='text-sm text-kumo-subtle'>For hosts without their own setting and new nodes</span>
          </span>
          <span className='flex flex-wrap gap-x-6 gap-y-2'>
            {dnsToggle('default', d.default, setDefault, 'DNS')}
            {dotToggle('default', d.default, setDefault, 'DoT')}
          </span>
          {webPort('default', d.default, setDefault, false, 'w-full')}
        </div>
        {data.hosts.map((h) => {
          const l = of(h.name);
          const set = (p: Partial<Listeners>) => setHost(h.name, p);
          return (
            <div key={h.name} className='flex flex-col gap-3 rounded-lg p-3 ring ring-kumo-line'>
              <span className='flex flex-wrap items-center gap-2'>
                <span className='font-medium'>{h.name}</span>
                <span className='text-kumo-subtle'>{h.role}</span>
                {!d.hosts[h.name] && <Badge variant='secondary'>Default</Badge>}
                <span className='flex-1' />
                {resetButton(h.name)}
              </span>
              <span className='flex flex-wrap gap-x-6 gap-y-2'>
                {dnsToggle(h.name, l, set, 'DNS')}
                {dotToggle(h.name, l, set, 'DoT')}
              </span>
              {webPort(h.name, l, set, h.role === 'controller', 'w-full')}
              <dl className='m-0 grid grid-cols-[90px_1fr] gap-x-3 gap-y-1 text-sm'>
                <dt className='text-kumo-subtle'>DNS status</dt>
                <dd className='m-0 min-w-0 wrap-break-word'>
                  <Serving on={h.effective.dns} s={h.dns} online={h.online} />
                </dd>
                <dt className='text-kumo-subtle'>DoT status</dt>
                <dd className='m-0 min-w-0 wrap-break-word'>
                  <Serving on={h.effective.dot} s={h.dot} online={h.online} />
                </dd>
              </dl>
            </div>
          );
        })}
      </div>

      <div className='overflow-x-auto border-t border-kumo-fill max-md:hidden'>
        <Table>
          <Table.Header>
            <Table.Row>
              <Table.Head>Host</Table.Head>
              <Table.Head className='w-20'>DNS</Table.Head>
              <Table.Head className='w-20'>
                <abbr title='DNS over TLS' className='no-underline'>
                  DoT
                </abbr>
              </Table.Head>
              <Table.Head className='w-56'>Web port</Table.Head>
              <Table.Head>DNS status</Table.Head>
              <Table.Head>DoT status</Table.Head>
              <Table.Head>
                <span className='sr-only'>Actions</span>
              </Table.Head>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            <Table.Row>
              <Table.Cell className='min-w-50'>
                <span className='block font-medium'>Default</span>
                <span className='block text-sm text-kumo-subtle'>For hosts without their own setting and new nodes</span>
              </Table.Cell>
              <Table.Cell>{dnsToggle('default', d.default, setDefault)}</Table.Cell>
              <Table.Cell>{dotToggle('default', d.default, setDefault)}</Table.Cell>
              <Table.Cell>{webPort('default', d.default, setDefault, false, 'w-52')}</Table.Cell>
              <Table.Cell />
              <Table.Cell />
              <Table.Cell />
            </Table.Row>
            {data.hosts.map((h) => {
              const l = of(h.name);
              const set = (p: Partial<Listeners>) => setHost(h.name, p);
              return (
                <Table.Row key={h.name}>
                  <Table.Cell className='min-w-50'>
                    <span className='flex flex-wrap items-center gap-x-2 gap-y-1'>
                      <span className='font-medium'>{h.name}</span>
                      <span className='text-kumo-subtle'>{h.role}</span>
                      {!d.hosts[h.name] && <Badge variant='secondary'>Default</Badge>}
                    </span>
                  </Table.Cell>
                  <Table.Cell>{dnsToggle(h.name, l, set)}</Table.Cell>
                  <Table.Cell>{dotToggle(h.name, l, set)}</Table.Cell>
                  <Table.Cell>{webPort(h.name, l, set, h.role === 'controller', 'w-52')}</Table.Cell>
                  <Table.Cell className='text-sm'>
                    <Serving on={h.effective.dns} s={h.dns} online={h.online} />
                  </Table.Cell>
                  <Table.Cell className='text-sm'>
                    <Serving on={h.effective.dot} s={h.dot} online={h.online} />
                  </Table.Cell>
                  <Table.Cell className='text-right'>{resetButton(h.name)}</Table.Cell>
                </Table.Row>
              );
            })}
          </Table.Body>
        </Table>
      </div>
    </Card>
  );
}

function joinTokenHint(source?: string | null): string {
  if (source === 'WARREN_JOIN_TOKEN') return "<the controller's WARREN_JOIN_TOKEN>";
  if (source) return `<contents of ${source} on the controller>`;
  return "<contents of join.token in the controller's data directory>";
}

export default function Nodes() {
  const { data, error, reload } = useLoad(() => api.get<NodesResponse>('/api/nodes'), [], 5000);
  const admin = useCan('cluster_admin');
  const toast = useToast();
  const [remove, setRemove] = useState<string | null>(null);
  const [update, setUpdate] = useState<NodeInfo | null>(null);
  const [updateAll, setUpdateAll] = useState(false);
  const [checking, setChecking] = useState(false);
  const [params, setParams] = useSearchParams();
  const details = params.get('node');
  const setDetails = (name: string | null) => setParams(name ? { node: name } : {}, { replace: true });
  const head = {
    title: 'Nodes',
    sub: 'Every node answers DNS on its own and keeps working from its last configuration when the controller is unreachable. Only the controller runs this interface.',
    docs: 'guides/nodes-and-protocols',
  };
  if (!data)
    return (
      <Page {...head}>
        <LoadState error={error} retry={reload} what='the nodes' />
      </Page>
    );
  const updatable = data.nodes.filter((n) => nodeOutdated(n, data.target_version) && nodeUpdatable(n)).sort((a, b) => Number(a.role === 'controller') - Number(b.role === 'controller'));
  const manual = data.nodes.filter((n) => nodeOutdated(n, data.target_version) && !nodeUpdatable(n) && n.update?.state.phase !== 'running');
  const checkNow = async () => {
    setChecking(true);
    try {
      const r = await api.post<UpdateInfo>('/api/update/check');
      if (r.check.error) toast(r.check.error, true);
      else {
        const fresh = await api.get<NodesResponse>('/api/nodes');
        const behind = fresh.nodes.filter((n) => nodeOutdated(n, fresh.target_version)).length;
        const nodes = `${behind} ${behind === 1 ? 'node' : 'nodes'}`;
        if (!behind) toast('All nodes are up to date');
        else if (r.available) toast(`Found WarrenDNS v${fresh.target_version}, ${nodes} can update`);
        else toast(`WarrenDNS v${fresh.target_version} is available for ${nodes}`);
      }
      reload();
    } catch (e) {
      toast(errMsg(e), true);
    } finally {
      setChecking(false);
    }
  };
  const detailNode = details ? data.nodes.find((n) => n.name === details) : undefined;
  const decide = async (id: string, approve: boolean) => {
    try {
      const r = await api.post<JoinRequest & { revoke_at_ca?: RevokeAtCa[]; warnings?: string[] }>(`/api/nodes/join/${encodeURIComponent(id)}/${approve ? 'approve' : 'reject'}`);
      for (const c of r?.revoke_at_ca ?? []) toast(revokeAtCaMessage(r.name, c), true);
      for (const w of r?.warnings ?? []) toast(w, true);
      toast(approve ? 'Node approved' : 'Request rejected');
      reload();
    } catch (e) {
      toast(errMsg(e), true);
    }
  };

  return (
    <Page {...head}>
      {data.pending.length > 0 && (
        <Card flush title='Join requests' docs='clustering' sub='Approve a server only if its code matches the one shown on its own screen.'>
          <div className='overflow-x-auto border-t border-kumo-fill'>
            <Table>
              <Table.Header>
                <Table.Row>
                  <Table.Head>Server</Table.Head>
                  <Table.Head>Address</Table.Head>
                  <Table.Head>Code</Table.Head>
                  <Table.Head>Requested</Table.Head>
                  <Table.Head>
                    <span className='sr-only'>Actions</span>
                  </Table.Head>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {data.pending.map((r) => (
                  <Table.Row key={r.id}>
                    <Table.Cell>
                      <Link to={`/nodes/join/${r.id}`} className='font-medium'>
                        {r.name}
                      </Link>
                      {r.replaces && <div className='text-sm text-kumo-warning'>Replaces the node {r.replaces}</div>}
                    </Table.Cell>
                    <Table.Cell className='font-mono text-sm'>{r.address}</Table.Cell>
                    <Table.Cell className='font-mono font-medium tracking-[.04em]'>{r.code}</Table.Cell>
                    <Table.Cell className='text-sm whitespace-nowrap text-kumo-subtle'>{timeAgo(r.requested_at)}</Table.Cell>
                    <Table.Cell className='text-right whitespace-nowrap'>
                      {admin && (
                        <span className='inline-flex gap-2'>
                          <Button size='sm' variant='secondary-destructive' onClick={() => decide(r.id, false)}>
                            Reject
                          </Button>
                          <Button size='sm' variant='primary' onClick={() => decide(r.id, true)}>
                            Approve
                          </Button>
                        </span>
                      )}
                    </Table.Cell>
                  </Table.Row>
                ))}
              </Table.Body>
            </Table>
          </div>
        </Card>
      )}

      <TableBox>
        <BoxStrip>
          <span className='min-w-0 flex-1 basis-80'>
            Configuration version <b className='font-medium text-kumo-default'>{data.config_version}</b>. A node is in sync when it runs the same version. Select a node for its details.
          </span>
          {admin && (
            <span className='flex flex-wrap items-center gap-2'>
              {manual.length > 0 && (
                <span className='text-sm'>
                  {manual.map((n) => n.name).join(', ')} {manual.length === 1 ? 'needs' : 'need'} updating by hand.
                </span>
              )}
              <Button size='sm' icon={<ArrowClockwiseIcon />} title='Check GitHub for a new release' loading={checking} onClick={checkNow}>
                Check for updates
              </Button>
              {(updatable.length > 0 || manual.length > 0) && (
                <Button size='sm' variant='primary' icon={<ArrowCircleUpIcon />} disabled={!updatable.length} onClick={() => setUpdateAll(true)}>
                  Update all
                </Button>
              )}
            </span>
          )}
        </BoxStrip>
        {data.nodes.length === 0 ? (
          <Empty icon={<HardDrivesIcon />} title='No nodes yet'>
            Add one with the steps under Add a node below.
          </Empty>
        ) : (
          <>
            <div className='flex flex-col gap-2 border-t border-kumo-fill p-2 md:hidden'>
              {data.nodes.map((n) => (
                <button
                  key={n.name}
                  type='button'
                  className='flex cursor-pointer items-center gap-3 rounded-lg bg-kumo-base p-3 text-left text-kumo-default ring ring-kumo-line hover:bg-kumo-overlay'
                  onClick={() => setDetails(n.name)}
                >
                  <span className='flex min-w-0 flex-1 flex-col gap-1.5'>
                    <span className='flex min-w-0 items-center gap-2'>
                      <span className='truncate font-medium'>{n.name}</span>
                      {n.role === 'controller' && <ControllerBadge />}
                    </span>
                    <span className='flex flex-wrap items-center gap-1.5 text-sm text-kumo-subtle'>
                      <Health n={n} />
                      {n.software_version && (
                        <>
                          <span className='font-mono'>v{n.software_version}</span>
                          <VersionBadge n={n} target={data.target_version} />
                        </>
                      )}
                    </span>
                    {n.address && <span className='truncate font-mono text-sm text-kumo-subtle'>{n.address}</span>}
                  </span>
                  <CaretRightIcon className='flex-none text-kumo-subtle' />
                </button>
              ))}
            </div>
            <div className='overflow-x-auto border-t border-kumo-fill max-md:hidden'>
              <Table layout='fixed' className='min-w-225'>
                <colgroup>
                  <col />
                  <col className='w-40' />
                  <col className='w-56' />
                  <col className='w-40' />
                  <col className='w-24' />
                  <col className='w-32' />
                  <col className='w-30' />
                </colgroup>
                <Table.Header>
                  <Table.Row>
                    <Table.Head>Node</Table.Head>
                    <Table.Head>Status</Table.Head>
                    <Table.Head>Version</Table.Head>
                    <Table.Head>Address</Table.Head>
                    <Table.Head className='text-right'>Queries/s</Table.Head>
                    <Table.Head>Last contact</Table.Head>
                    <Table.Head>
                      <span className='sr-only'>Actions</span>
                    </Table.Head>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {data.nodes.map((n) => {
                    const outdated = admin && nodeOutdated(n, data.target_version);
                    const controller = n.role === 'controller';
                    return (
                      <Table.Row key={n.name}>
                        <Table.Cell>
                          <span className='flex min-w-0 items-center gap-2'>
                            <button type='button' className='min-w-0 cursor-pointer truncate font-medium text-kumo-default hover:text-kumo-link hover:underline' onClick={() => setDetails(n.name)}>
                              {n.name}
                            </button>
                            {controller && <ControllerBadge />}
                          </span>
                        </Table.Cell>
                        <Table.Cell>
                          <Health n={n} />
                        </Table.Cell>
                        <Table.Cell>
                          {n.software_version ? (
                            <span className='inline-flex items-center gap-2'>
                              <span className='font-mono text-sm'>v{n.software_version}</span>
                              <VersionBadge n={n} target={data.target_version} />
                            </span>
                          ) : (
                            <Dash />
                          )}
                        </Table.Cell>
                        <Table.Cell className='truncate font-mono text-sm'>{n.address || <Dash />}</Table.Cell>
                        <Table.Cell className='text-right tabular-nums'>{n.last_seen ? n.qps : <Dash />}</Table.Cell>
                        <Table.Cell className='text-sm whitespace-nowrap text-kumo-subtle'>{timeAgo(n.last_seen)}</Table.Cell>
                        <Table.Cell>
                          <div className='flex justify-end gap-1'>
                            {outdated && !updateDisabledReason(n) ? <UpdateButton icon n={n} target={data.target_version} onUpdate={() => setUpdate(n)} /> : <span className='w-7.5' />}
                            {admin && !controller ? (
                              <Button variant='ghost' size='sm' shape='square' icon={<TrashIcon />} aria-label={`Remove ${n.name}`} title='Remove from cluster' onClick={() => setRemove(n.name)} />
                            ) : (
                              <span className='w-7.5' />
                            )}
                            <Button variant='ghost' size='sm' shape='square' icon={<CaretRightIcon />} aria-label={`Details of ${n.name}`} title='Details' onClick={() => setDetails(n.name)} />
                          </div>
                        </Table.Cell>
                      </Table.Row>
                    );
                  })}
                </Table.Body>
              </Table>
            </div>
          </>
        )}
      </TableBox>

      <ProtocolsCard admin={admin} />

      <Card title='Add a node' docs='clustering' sub='Nodes run the same image as the controller.'>
        <ol className='grid list-decimal gap-1.5 pl-5 leading-normal'>
          <li>
            Start WarrenDNS on the new server and open <span className='font-mono text-sm'>https://&lt;server&gt;:8443</span> in your browser.
          </li>
          <li>
            Choose <b className='font-medium'>Join an existing cluster</b> and enter <span className='font-mono text-sm'>{location.origin}</span>.
          </li>
          <li>
            You are sent back here. Approve the request if the codes match. This controller's code is <b className='font-mono font-medium'>{data.code}</b>.
          </li>
        </ol>
        <div className='flex flex-col gap-2.5'>
          <span className='text-sm text-kumo-subtle'>For automated deployments, configure the node with environment variables instead. The join token admits it without approval:</span>
          <pre className='m-0 rounded-lg bg-kumo-recessed p-3.5 font-mono text-xs wrap-anywhere whitespace-pre-wrap ring ring-kumo-hairline'>
            {`WARREN_ROLE=node
WARREN_CONTROLLER_URL=${location.origin}
WARREN_CONTROLLER_FINGERPRINT=${data.fingerprint}
WARREN_JOIN_TOKEN=${joinTokenHint(data.join_token_source)}`}
          </pre>
          <span className='text-sm font-medium'>Controller fingerprint</span>
          {/* Kumo's ClipboardText adds a second Notifications region */}
          <div className='flex items-start gap-2 rounded-lg bg-kumo-base py-1.5 pr-1.5 pl-3 ring ring-kumo-line'>
            <span className='min-w-0 flex-1 py-1 font-mono text-sm wrap-anywhere'>{data.fingerprint}</span>
            <Button
              variant='ghost'
              size='sm'
              shape='square'
              icon={<CopyIcon />}
              aria-label='Copy controller fingerprint'
              onClick={() =>
                navigator.clipboard.writeText(data.fingerprint).then(
                  () => toast('Fingerprint copied'),
                  () => toast("Couldn't copy, select the fingerprint and copy it by hand", true)
                )
              }
            />
          </div>
          <span className='text-sm text-kumo-subtle'>The join token is a secret and is not shown here.</span>
        </div>
      </Card>
      {detailNode && (
        <NodeDetails
          n={detailNode}
          data={data}
          admin={admin}
          onClose={() => setDetails(null)}
          onUpdate={() => {
            setDetails(null);
            setUpdate(detailNode);
          }}
          onRemove={() => {
            setDetails(null);
            setRemove(detailNode.name);
          }}
        />
      )}
      {updateAll && (
        <Confirm
          title={`Update ${updatable.length} ${updatable.length === 1 ? 'node' : 'nodes'} to v${data.target_version}?`}
          confirmLabel='Update all'
          safe
          onClose={() => setUpdateAll(false)}
          onConfirm={async () => {
            const failed: string[] = [];
            for (const n of updatable) {
              try {
                await api.post('/api/update', { node: n.name });
              } catch (e) {
                failed.push(`${n.name}: ${errMsg(e)}`);
              }
            }
            for (const f of failed) toast(f, true);
            if (failed.length < updatable.length) toast(`Updating ${updatable.length - failed.length} ${updatable.length - failed.length === 1 ? 'node' : 'nodes'}`);
            reload();
          }}
        >
          <ul className='grid gap-1 pl-5'>
            {updatable.map((n) => (
              <li key={n.name} className='list-disc'>
                <b className='font-medium text-kumo-default'>{n.name}</b> <span className='font-mono text-sm'>v{n.software_version}</span>
              </li>
            ))}
          </ul>
          <p className='mt-2'>
            Each one installs the new version and restarts, the others keep answering DNS in the meantime.
            {updatable.some((n) => n.role === 'controller') && ' The controller goes last: the web interface is gone for a few seconds and comes back with the new version.'}
          </p>
          {manual.length > 0 && (
            <p className='mt-2'>
              Not included, update by hand:{' '}
              {manual.map((n, i) => (
                <span key={n.name}>
                  {i > 0 && ', '}
                  <a href={updateDocsUrl(n)} target='_blank' rel='noreferrer' title={`How to update ${n.name}`}>
                    {n.name}
                  </a>
                </span>
              ))}
              .
            </p>
          )}
        </Confirm>
      )}
      {update && (
        <Confirm
          title={`Update ${update.name} to v${data.target_version}?`}
          confirmLabel='Update'
          safe
          onClose={() => setUpdate(null)}
          onConfirm={async () => {
            await api.post('/api/update', { node: update.name });
            toast(`Updating ${update.name}`);
            reload();
          }}
        >
          {update.update?.method === 'binary' ? 'It downloads the release from GitHub, replaces its executable and restarts.' : `It installs the new package with ${update.update?.method}, which restarts it.`}{' '}
          {update.role === 'controller'
            ? 'The web interface is gone for a few seconds and comes back with the new version.'
            : 'It answers DNS again a few seconds later, the other servers keep answering in the meantime.'}
        </Confirm>
      )}
      {remove && (
        <Confirm
          title={`Remove ${remove}?`}
          confirmLabel='Remove'
          onClose={() => setRemove(null)}
          onConfirm={async () => {
            const r = await api.del<{ revoke_at_ca: RevokeAtCa[]; warnings?: string[] }>(`/api/nodes/${encodeURIComponent(remove)}`);
            for (const c of r?.revoke_at_ca ?? []) toast(revokeAtCaMessage(remove, c), true);
            for (const w of r?.warnings ?? []) toast(w, true);
            toast(`${remove} removed from the cluster`);
            reload();
          }}
        >
          The controller stops accepting the certificate of <b className='font-medium text-kumo-default'>{remove}</b> right away. The server keeps answering DNS with its last configuration until you stop it. If
          it has the join token (<span className='font-mono'>WARREN_JOIN_TOKEN</span>), it is admitted again on its next contact: stop it or take the token off it first, or give the controller a new join token.
          Without the token, its next contact shows up here as a join request. Its TLS certificate is removed and revoked if it came from Let's Encrypt; so is the shared certificate of older versions if it is
          still in use.
        </Confirm>
      )}
    </Page>
  );
}
