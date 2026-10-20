import { useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AlertCircle, ArrowUpCircle, CheckCircle2, ChevronRight, Copy, ExternalLink, RefreshCw, Server, Trash2 } from 'lucide-react';
import { api, nodeOutdated, nodeUpdatable, revokeAtCaMessage, timeAgo, UPDATE_METHODS, updateDocsUrl, type JoinRequest, type Listeners, type ListenersInfo, type NodeWeb, type NodeInfo, type NodesResponse, type RevokeAtCa, type ServingStatus, type UpdateInfo } from '../api';
import { Card, Confirm, Empty, LoadState, Modal, Notice, PageHead, Toggle, errMsg, sentence, useIsAdmin, useLoad, useToast } from '../components/ui';

function fmtUptime(secs: number): string {
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  if (d > 0) return `${d}d ${h}h`;
  return `${h}h ${Math.floor((secs % 3600) / 60)}m`;
}

function Health({ n }: { n: NodeInfo }) {
  if (!n.last_seen)
    return (
      <span className='inline-flex items-center gap-1.5 text-[13px] font-medium'>
        <span className='dot warn' />
        Never connected
      </span>
    );
  if (!n.online)
    return (
      <span className='inline-flex items-center gap-1.5 text-[13px] font-medium'>
        <span className='dot danger' />
        Offline
      </span>
    );
  if (!n.in_sync)
    return (
      <span className='inline-flex items-center gap-1.5 text-[13px] font-medium'>
        <span className='dot warn' />
        Syncing
      </span>
    );
  return (
    <span className='inline-flex items-center gap-1.5 text-[13px] font-medium'>
      <span className='dot ok' />
      Healthy
    </span>
  );
}

function VersionBadge({ n, target }: { n: NodeInfo; target: string }) {
  const u = n.update;
  if (u?.state.phase === 'running')
    return (
      <span className='badge info' title='The node restarts when done'>
        <RefreshCw className='animate-spin' /> Updating
      </span>
    );
  if (u?.state.phase === 'failed')
    return (
      <span className='badge danger' title={`Update to v${u.state.version} failed: ${u.state.error}`}>
        <AlertCircle /> Update failed
      </span>
    );
  if (nodeOutdated(n, target))
    return (
      <span className='badge warn' title={`v${target} is available`}>
        <ArrowUpCircle /> v{target}
      </span>
    );
  return (
    <span className='badge ok' title='Up to date'>
      <CheckCircle2 /> Latest
    </span>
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
  return (
    <span className={`inline-flex ${why ? 'cursor-not-allowed' : ''}`} title={why ?? (icon ? `Update to v${target}` : undefined)}>
      <button
        className={`btn disabled:pointer-events-none ${icon ? 'btn-ghost btn-sm btn-icon' : 'btn-primary'}`}
        aria-label={icon ? `Update ${n.name} to v${target}${why ? `, ${why}` : ''}` : undefined}
        disabled={!!why}
        onClick={onUpdate}
      >
        <ArrowUpCircle />
        {!icon && ` Update to v${target}`}
      </button>
    </span>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className='text-small text-muted'>{label}</dt>
      <dd className='m-0 min-w-0 text-[13px] wrap-break-word'>{children}</dd>
    </>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className='mb-2'>{title}</h3>
      <dl className='m-0 grid grid-cols-[150px_1fr] items-baseline gap-x-4 gap-y-1.5'>{children}</dl>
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
          {n.name} {n.role === 'controller' && <span className='badge accent'>Controller</span>}
        </span>
      }
      onClose={onClose}
      footer={
        admin && (
          <>
            {n.role !== 'controller' && (
              <button className='btn btn-danger mr-auto' onClick={onRemove}>
                <Trash2 /> Remove from cluster
              </button>
            )}
            {outdated && manualUpdateReason(n) && (
              <a className='btn hover:no-underline' href={updateDocsUrl(n)} target='_blank' rel='noreferrer'>
                <ExternalLink /> Update instructions
              </a>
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
            <span className='text-danger'>{n.sync_error}</span>
          </Field>
        )}
        <Field label='Address'>
          <span className='font-mono'>{n.address || '-'}</span>
        </Field>
        <Field label='Last contact'>{n.last_seen ? `${timeAgo(n.last_seen)} (${new Date(n.last_seen).toLocaleString()})` : 'Never'}</Field>
        {n.started_at && <Field label='Running since'>{new Date(n.started_at).toLocaleString()}</Field>}
        <Field label='Certificate'>
          {n.fingerprint ? (
            <span className='font-mono text-xs break-all' title='SHA-256 fingerprint'>
              {n.fingerprint}
            </span>
          ) : (
            '-'
          )}
          {n.code && <div className='text-small text-muted'>Code {n.code}</div>}
        </Field>
      </Section>

      <Section title='Software'>
        <Field label='Version'>
          <span className='inline-flex items-center gap-2'>
            <span className='font-mono'>{n.software_version ? `v${n.software_version}` : '-'}</span>
            {n.software_version && <VersionBadge n={n} target={target} />}
          </span>
        </Field>
        {u && <Field label='Installed as'>{sentence(UPDATE_METHODS[u.method])}</Field>}
        {u?.state.phase === 'running' && <Field label='Update'>Updating to v{u.state.version}, restarts when done</Field>}
        {u?.state.phase === 'failed' && (
          <Field label='Last update'>
            <span className='text-danger'>
              Update to v{u.state.version} failed: {u.state.error}
            </span>
          </Field>
        )}
        {outdated && manualUpdateReason(n) && (
          <Field label='Update'>
            {manualUpdateReason(n)}{' '}
            <a href={updateDocsUrl(n)} target='_blank' rel='noreferrer' className='inline-flex items-center gap-1 whitespace-nowrap'>
              How to update <ExternalLink size={12} />
            </a>
          </Field>
        )}
      </Section>

      {s && (
        <Section title='System'>
          <Field label='Operating system'>{[s.os_name, s.os_version].filter(Boolean).join(' ') || '-'}</Field>
          {s.kernel && <Field label='Kernel'>{s.kernel}</Field>}
          <Field label='Hardware'>
            {[s.arch, s.cpus > 0 && `${s.cpus} CPU${s.cpus === 1 ? '' : 's'}`, s.memory_bytes > 0 && `${(s.memory_bytes / 1024 ** 3).toFixed(1)} GB memory`].filter(Boolean).join(' · ')}
          </Field>
          {s.uptime_secs > 0 && <Field label='Host uptime'>{fmtUptime(s.uptime_secs)}</Field>}
        </Section>
      )}

      <Section title='DNS'>
        <Field label='Configuration'>
          {n.last_seen ? `v${n.config_version}` : '-'}
          {n.last_seen && <span className='text-muted'>{n.config_version === data.config_version ? ', in sync' : `, controller is at v${data.config_version}`}</span>}
        </Field>
        <Field label='Queries/s'>{n.qps}</Field>
        <Field label='Total queries'>{n.total_queries.toLocaleString()}</Field>
        <Field label='Cache entries'>{n.cache_entries.toLocaleString()}</Field>
        <Field label='List rules'>
          {rules.toLocaleString()}
          {n.blocklists.length > 0 && (
            <ul className='mt-1 grid gap-0.5 pl-0 text-small text-muted'>
              {n.blocklists.map((b) => (
                <li key={b.id || b.name} className='list-none'>
                  {b.name}: {b.rules.toLocaleString()}
                  {b.error && <span className='text-danger'> ({b.error})</span>}
                </li>
              ))}
            </ul>
          )}
        </Field>
        {n.upstreams.length > 0 && (
          <Field label='Upstreams'>
            <ul className='grid gap-0.5 pl-0'>
              {n.upstreams.map((up) => (
                <li key={up.name} className='flex list-none items-center gap-1.5'>
                  <span className={`dot ${up.up ? 'ok' : 'danger'}`} />
                  <span className='font-mono text-small'>{up.name}</span>
                  <span className='text-small text-muted'>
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
  if (!online) return <span className='text-faint'>Not reporting</span>;
  if (!s) return <span className='text-faint'>{on ? 'Needs an update' : '-'}</span>;
  if (s.error) return <span className='text-danger'>{sentence(s.error)}</span>;
  if (!on) return <span className='text-faint'>Off</span>;
  return s.listening.length ? <span className='font-mono'>{s.listening.join(', ')}</span> : <span className='text-faint'>Starting…</span>;
}

type Draft = { default: Listeners; hosts: Record<string, Listeners> };

function ProtocolsCard({ admin }: { admin: boolean }) {
  const { data, error, reload } = useLoad(() => api.get<ListenersInfo>('/api/listeners'), [], 5000);
  const toast = useToast();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  if (!data)
    return error ? (
      <Card id='protocols' title='Protocols & web port'>
        <LoadState error={error} retry={reload} what='the protocol settings' />
      </Card>
    ) : null;
  const saved: Draft = { default: data.default, hosts: Object.fromEntries(data.hosts.filter((h) => h.own).map((h) => [h.name, h.own!])) };
  const d = draft ?? saved;
  const dirty = draft !== null && JSON.stringify(draft) !== JSON.stringify(saved);
  const of = (name: string) => d.hosts[name] ?? d.default;
  const setHost = (name: string, p: Partial<Listeners>) => setDraft({ ...d, hosts: { ...d.hosts, [name]: { ...of(name), ...p } } });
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
  const pair = (who: string, l: Listeners, set: (p: Partial<Listeners>) => void, controller = false) => (
    <>
      <td>
        <Toggle checked={l.dns} disabled={!admin} ariaLabel={`Plain DNS, ${who}`} onChange={(v) => set({ dns: v })} />
      </td>
      <td>
        <Toggle checked={l.dot} disabled={!admin} ariaLabel={`DNS over TLS, ${who}`} onChange={(v) => set({ dot: v })} />
      </td>
      <td>
        {controller ? (
          <span className='text-small text-faint'>Web interface</span>
        ) : (
          <select className='input w-50' disabled={!admin} aria-label={`Web port, ${who}`} value={l.web} onChange={(e) => set({ web: e.target.value as NodeWeb })}>
            <option value='redirect'>Redirect to controller</option>
            <option value='warn'>Notice, then redirect</option>
            <option value='off'>Off (port closed)</option>
          </select>
        )}
      </td>
    </>
  );
  return (
    <Card
      id='protocols'
      title='Protocols & web port'
      sub={
        <>
          Which hosts answer plain DNS (port 53) and DNS over TLS (port 853, uses each host's <Link to='/tls'>TLS certificate</Link>), and what browsers get on a node's web port. Hosts apply changes within seconds of saving.
        </>
      }
      actions={
        admin && (
          <>
            {dirty && (
              <button className='btn' onClick={() => setDraft(null)}>
                Discard
              </button>
            )}
            <button className='btn btn-primary' disabled={!dirty || busy} onClick={save}>
              Save
            </button>
          </>
        )
      }
    >
      {nothing.length > 0 && (
        <div className='px-5 pt-4'>
          <Notice warn>{nothing.map((h) => h.name).join(', ')} would answer no DNS at all.</Notice>
        </div>
      )}
      <div className='overflow-x-auto'>
        <table className='tbl'>
          <thead>
            <tr>
              <th>Host</th>
              <th>DNS</th>
              <th>
                <abbr title='DNS over TLS' className='no-underline'>
                  DoT
                </abbr>
              </th>
              <th>Web port</th>
              <th>DNS status</th>
              <th>DoT status</th>
              <th>
                <span className='sr-only'>Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td className='min-w-50'>
                <b>Default</b>
                <div className='text-small text-muted'>For hosts without their own setting and new nodes</div>
              </td>
              {pair('default', d.default, (p) => setDraft({ ...d, default: { ...d.default, ...p } }))}
              <td />
              <td />
              <td />
            </tr>
            {data.hosts.map((h) => {
              const l = of(h.name);
              const own = !!d.hosts[h.name];
              return (
                <tr key={h.name}>
                  <td className='min-w-50'>
                    <b>{h.name}</b> <span className='text-faint'>{h.role}</span>
                    {!own && <span className='ml-2 badge'>Default</span>}
                  </td>
                  {pair(h.name, l, (p) => setHost(h.name, p), h.role === 'controller')}
                  <td className='text-small'>
                    <Serving on={h.effective.dns} s={h.dns} online={h.online} />
                  </td>
                  <td className='text-small'>
                    <Serving on={h.effective.dot} s={h.dot} online={h.online} />
                  </td>
                  <td className='text-right'>
                    {admin && own && (
                      <button className='btn btn-sm' onClick={() => reset(h.name)}>
                        Use default
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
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
  const admin = useIsAdmin();
  const toast = useToast();
  const [remove, setRemove] = useState<string | null>(null);
  const [update, setUpdate] = useState<NodeInfo | null>(null);
  const [updateAll, setUpdateAll] = useState(false);
  const [checking, setChecking] = useState(false);
  const [params, setParams] = useSearchParams();
  const details = params.get('node');
  const setDetails = (name: string | null) => setParams(name ? { node: name } : {}, { replace: true });
  if (!data) return <LoadState error={error} retry={reload} what='the nodes' />;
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
  const copy = (s: string) => navigator.clipboard.writeText(s).then(() => toast('Copied'));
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
    <div className='mx-auto flex w-full max-w-310 flex-col gap-5'>
      <PageHead title='Nodes' sub='Every node answers DNS on its own and keeps working from its last configuration when the controller is unreachable. Only the controller runs this interface.' />

      {data.pending.length > 0 && (
        <Card title='Join requests' sub='Approve a server only if its code matches the one shown on its own screen.'>
          <div className='overflow-x-auto'>
            <table className='tbl'>
              <thead>
                <tr>
                  <th>Server</th>
                  <th>Address</th>
                  <th>Code</th>
                  <th>Requested</th>
                  <th>
                    <span className='sr-only'>Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.pending.map((r) => (
                  <tr key={r.id} className='hover:bg-[#fafbfc]'>
                    <td>
                      <Link to={`/nodes/join/${r.id}`}>
                        <b>{r.name}</b>
                      </Link>
                      {r.replaces && <div className='text-small text-warn'>Replaces the node {r.replaces}</div>}
                    </td>
                    <td className='font-mono text-small'>{r.address}</td>
                    <td className='font-mono text-small'>
                      <b>{r.code}</b>
                    </td>
                    <td className='text-small text-muted'>{timeAgo(r.requested_at)}</td>
                    <td className='text-right whitespace-nowrap'>
                      {admin && (
                        <>
                          <button className='btn btn-sm btn-danger' onClick={() => decide(r.id, false)}>
                            Reject
                          </button>{' '}
                          <button className='btn btn-sm btn-primary' onClick={() => decide(r.id, true)}>
                            Approve
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Card
        title='Cluster members'
        sub={
          <>
            Configuration version <b>{data.config_version}</b>. A node is in sync when it runs the same version. Select a node for its details.
          </>
        }
        actions={
          admin && (
            <>
              <button className='btn btn-icon' aria-label='Check for updates' title='Check GitHub for a new release' onClick={checkNow} disabled={checking}>
                <RefreshCw className={checking ? 'animate-spin' : ''} />
              </button>
              {(updatable.length > 0 || manual.length > 0) && (
                <span
                  className={`inline-flex ${updatable.length ? '' : 'cursor-not-allowed'}`}
                  title={manual.length ? `${manual.map((n) => n.name).join(', ')} ${manual.length === 1 ? 'needs' : 'need'} updating by hand` : undefined}
                >
                  <button className='btn btn-primary disabled:pointer-events-none' disabled={!updatable.length} onClick={() => setUpdateAll(true)}>
                    <ArrowUpCircle /> Update all
                  </button>
                </span>
              )}
            </>
          )
        }
      >
        {data.nodes.length === 0 ? (
          <Empty icon={<Server />} title='No nodes reported yet' />
        ) : (
          <div className='overflow-x-auto'>
            <table className='tbl min-w-225 table-fixed'>
              <colgroup>
                <col />
                <col className='w-37.5' />
                <col className='w-52.5' />
                <col className='w-37.5' />
                <col className='w-24' />
                <col className='w-30' />
                <col className='w-32' />
              </colgroup>
              <thead>
                <tr>
                  <th>Node</th>
                  <th>Status</th>
                  <th>Version</th>
                  <th>Address</th>
                  <th className='text-right tabular-nums'>Queries/s</th>
                  <th>Last contact</th>
                  <th>
                    <span className='sr-only'>Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.nodes.map((n) => {
                  const outdated = admin && nodeOutdated(n, data.target_version);
                  const controller = n.role === 'controller';
                  return (
                    <tr key={n.name} className='cursor-pointer hover:bg-[#fafbfc]' onClick={() => setDetails(n.name)}>
                      <td className='truncate'>
                        <button className='cursor-pointer font-semibold text-fg hover:text-primary hover:underline' onClick={() => setDetails(n.name)}>
                          {n.name}
                        </button>{' '}
                        {controller && <span className='badge accent'>Controller</span>}
                      </td>
                      <td title={n.sync_error ?? undefined}>
                        <Health n={n} />
                      </td>
                      <td>
                        {n.software_version ? (
                          <span className='inline-flex items-center gap-2'>
                            <span className='font-mono text-small'>v{n.software_version}</span>
                            <VersionBadge n={n} target={data.target_version} />
                          </span>
                        ) : (
                          <span className='text-faint'>-</span>
                        )}
                      </td>
                      <td className='truncate font-mono text-small'>
                        {n.address || '-'}
                      </td>
                      <td className='text-right tabular-nums'>{n.last_seen ? n.qps : '-'}</td>
                      <td className='text-small whitespace-nowrap text-muted'>{timeAgo(n.last_seen)}</td>
                      <td onClick={(e) => e.stopPropagation()}>
                        {/* fixed slots, an absent button leaves its gap */}
                        <div className='flex justify-end gap-1'>
                          {outdated ? (
                            <UpdateButton icon n={n} target={data.target_version} onUpdate={() => setUpdate(n)} />
                          ) : (
                            <span className='w-7.5' />
                          )}
                          {admin ? (
                            // disabled buttons get no pointer events in every browser, the wrapper takes the hover
                            <span className={`inline-flex ${controller ? 'cursor-not-allowed' : ''}`} title={controller ? "The controller can't be removed" : 'Remove from cluster'}>
                              <button
                                className='btn btn-ghost btn-sm btn-icon disabled:pointer-events-none'
                                aria-label={controller ? `Remove ${n.name}, the controller can't be removed` : `Remove ${n.name}`}
                                disabled={controller}
                                onClick={() => setRemove(n.name)}
                              >
                                <Trash2 />
                              </button>
                            </span>
                          ) : (
                            <span className='w-7.5' />
                          )}
                          <button className='btn btn-ghost btn-sm btn-icon' aria-label={`Details of ${n.name}`} title='Details' onClick={() => setDetails(n.name)}>
                            <ChevronRight />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <ProtocolsCard admin={admin} />

      <Card title='Add a node' sub='Nodes run the same image as the controller.'>
        <div className='flex flex-col gap-4 p-5'>
          <ol className='grid list-decimal gap-1.5 pl-5 leading-normal'>
            <li>
              Start WarrenDNS on the new server and open <span className='font-mono text-small'>https://&lt;server&gt;:8443</span> in your browser.
            </li>
            <li>
              Choose <b>Join an existing cluster</b> and enter <span className='font-mono text-small'>{location.origin}</span>.
            </li>
            <li>
              You are sent back here. Approve the request if the codes match. This controller's code is <b className='font-mono text-small'>{data.code}</b>.
            </li>
          </ol>
          <div className='flex flex-col gap-2.5'>
            <span className='text-small text-muted'>For automated deployments, configure the node with environment variables instead. The join token admits it without approval:</span>
            <pre className='m-0 rounded border border-line bg-surface-2 p-3.5 font-mono text-xs break-all whitespace-pre-wrap'>
              {`WARREN_ROLE=node
WARREN_CONTROLLER_URL=${location.origin}
WARREN_CONTROLLER_FINGERPRINT=${data.fingerprint}
WARREN_JOIN_TOKEN=${joinTokenHint(data.join_token_source)}`}
            </pre>
            <div className='flex flex-wrap items-center gap-2.5'>
              <button className='btn btn-sm' onClick={() => copy(data.fingerprint)}>
                <Copy /> Copy fingerprint
              </button>
              <span className='text-small text-muted'>The join token is a secret and is not shown here.</span>
            </div>
          </div>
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
                <b>{n.name}</b> <span className='text-muted'>v{n.software_version}</span>
              </li>
            ))}
          </ul>
          <p className='mt-2'>
            Each one installs the new version and restarts, the others keep answering DNS in the meantime.
            {updatable.some((n) => n.role === 'controller') && ' The controller goes last: the web interface is gone for a few seconds and comes back with the new version.'}
          </p>
          {manual.length > 0 && (
            <p className='mt-2 text-muted'>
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
          {update.role === 'controller' ? 'The web interface is gone for a few seconds and comes back with the new version.' : 'It answers DNS again a few seconds later, the other servers keep answering in the meantime.'}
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
          The controller stops accepting the certificate of <b>{remove}</b> right away. The server keeps answering DNS with its last configuration until you stop it. If it has the join token (<span className='font-mono'>WARREN_JOIN_TOKEN</span>), it is admitted again on its next contact: stop it or take the token off it first, or give the controller a new join token. Without the token, its next contact shows up here as a join request. Its TLS certificate is removed and revoked if it came from Let's Encrypt; so is the shared certificate of older versions if it is still in use.
        </Confirm>
      )}
    </div>
  );
}
