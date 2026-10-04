import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpCircle, Copy, RefreshCw, Server, Trash2 } from 'lucide-react';
import { api, compareVersions, fmtNumber, revokeAtCaMessage, timeAgo, UPDATE_METHODS, type JoinRequest, type Listeners, type ListenersInfo, type NodeWeb, type NodeInfo, type NodesResponse, type RevokeAtCa, type ServingStatus, type SystemInfo, type UpdateInfo } from '../api';
import { Card, Confirm, Empty, LoadState, Notice, PageHead, Toggle, errMsg, sentence, useIsAdmin, useLoad, useToast } from '../components/ui';

function fmtUptime(secs: number): string {
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  if (d > 0) return `${d}d ${h}h`;
  return `${h}h ${Math.floor((secs % 3600) / 60)}m`;
}

function SystemLine({ s }: { s: SystemInfo }) {
  const parts = [
    [s.os_name, s.os_version].filter(Boolean).join(' '),
    s.arch,
    s.cpus > 0 && `${s.cpus} CPU${s.cpus === 1 ? '' : 's'}`,
    s.memory_bytes > 0 && `${(s.memory_bytes / 1024 ** 3).toFixed(1)} GB`,
    s.uptime_secs > 0 && `host up ${fmtUptime(s.uptime_secs)}`,
  ].filter(Boolean);
  return (
    <div className='text-small text-muted' title={[s.kernel, s.install && `installed as ${s.install}`].filter(Boolean).join(', ')}>
      {parts.join(' · ')}
    </div>
  );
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

function NodeUpdate({ n, target, admin, onUpdate }: { n: NodeInfo; target: string; admin: boolean; onUpdate: () => void }) {
  const u = n.update;
  const outdated = !!n.software_version && compareVersions(target, n.software_version) > 0;
  if (u?.state.phase === 'running')
    return (
      <div className='mt-1 inline-flex items-center gap-1.5 text-small text-warn'>
        <RefreshCw size={13} className='animate-spin' /> Updating to v{u.state.version}, restarts when done
      </div>
    );
  return (
    <>
      {u?.state.phase === 'failed' && (
        <div className='mt-1 max-w-[420px] text-small text-danger'>
          Update to v{u.state.version} failed: {u.state.error}
        </div>
      )}
      {outdated &&
        (!u ? (
          <div className='mt-1 text-small text-muted'>v{target} is available. This version can't update itself, update it by hand.</div>
        ) : u.blocked ? (
          <div className='mt-1 max-w-[420px] text-small text-muted' title={UPDATE_METHODS[u.method]}>
            v{target} is available. {UPDATE_METHODS[u.method]}: {u.blocked}
          </div>
        ) : admin ? (
          <button className='btn btn-sm btn-primary mt-1.5' onClick={onUpdate} title={`Installed as ${UPDATE_METHODS[u.method]}`}>
            <ArrowUpCircle /> Update to v{target}
          </button>
        ) : (
          <div className='mt-1 text-small text-muted'>v{target} is available.</div>
        ))}
    </>
  );
}

function UpdatesCard({ admin }: { admin: boolean }) {
  const { data, error, reload } = useLoad(() => api.get<UpdateInfo>('/api/update'), [], 30000);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  if (!data)
    return error ? (
      <Card id='updates' title='Updates'>
        <LoadState error={error} retry={reload} what='the update status' />
      </Card>
    ) : null;
  const { check } = data;
  const checkNow = async () => {
    setBusy(true);
    try {
      const r = await api.post<UpdateInfo>('/api/update/check');
      toast(r.check.error ? r.check.error : r.available ? `WarrenDNS ${r.check.latest?.version} is available` : 'WarrenDNS is up to date', !!r.check.error);
      reload();
    } catch (e) {
      toast(errMsg(e), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card
      id='updates'
      title='Updates'
      actions={
        admin &&
        check.enabled && (
          <button className='btn' onClick={checkNow} disabled={busy}>
            <RefreshCw className={busy ? 'animate-spin' : ''} /> Check now
          </button>
        )
      }
      sub={
        <>
          <p>
            {!check.enabled ? (
              <>
                Looking for new releases is turned off (<span className='font-mono'>WARREN_UPDATE_CHECK=off</span>). Nodes can still be updated to the controller's version.
              </>
            ) : check.latest ? (
              <>
                Newest release:{' '}
                <a href={check.latest.url} target='_blank' rel='noreferrer'>
                  <b>v{check.latest.version}</b>
                </a>
                . Last looked {timeAgo(check.checked_at)}.
              </>
            ) : check.checked_at ? (
              <>No release found yet. Last looked {timeAgo(check.checked_at)}.</>
            ) : (
              <>The controller looks for new releases on GitHub every 6 hours.</>
            )}{' '}
            Packages update through apt or dnf, standalone binaries replace themselves, and servers in Docker only show that an update is available.
          </p>
          {check.error && <p className='mt-1 text-small text-danger'>{check.error}</p>}
        </>
      }
    />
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
          <select className='input w-[200px]' disabled={!admin} aria-label={`Web port, ${who}`} value={l.web} onChange={(e) => set({ web: e.target.value as NodeWeb })}>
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
              <td className='min-w-[200px]'>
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
                  <td className='min-w-[200px]'>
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
  if (!data) return <LoadState error={error} retry={reload} what='the nodes' />;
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
    <div className='mx-auto flex w-full max-w-[1240px] flex-col gap-5'>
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
            Configuration version <b>{data.config_version}</b>. A node is in sync when it runs the same version. Each server is identified by its own certificate; the code is the start of its fingerprint.
          </>
        }
      >
        {data.nodes.length === 0 ? (
          <Empty icon={<Server />} title='No nodes reported yet' />
        ) : (
          <div className='overflow-x-auto'>
            <table className='tbl'>
              <thead>
                <tr>
                  <th>Node</th>
                  <th>Status</th>
                  <th>Address</th>
                  <th>Code</th>
                  <th className='text-right tabular-nums'>Config</th>
                  <th className='text-right tabular-nums'>Queries/s</th>
                  <th className='text-right tabular-nums'>Total</th>
                  <th className='text-right tabular-nums'>Cache</th>
                  <th className='text-right tabular-nums'>List rules</th>
                  <th>Last contact</th>
                  <th>
                    <span className='sr-only'>Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.nodes.map((n) => (
                  <tr key={n.name} className='hover:bg-[#fafbfc]'>
                    <td className='min-w-[220px]'>
                      <b>{n.name}</b> {n.role === 'controller' && <span className='badge accent'>Controller</span>}
                      {n.started_at && (
                        <div className='text-small text-muted'>
                          v{n.software_version} · up since {new Date(n.started_at).toLocaleString()}
                        </div>
                      )}
                      {n.system && <SystemLine s={n.system} />}
                      {n.sync_error && <div className='text-small text-danger'>{n.sync_error}</div>}
                      <NodeUpdate n={n} target={data.target_version} admin={admin} onUpdate={() => setUpdate(n)} />
                    </td>
                    <td>
                      <Health n={n} />
                    </td>
                    <td className='font-mono text-small'>{n.address}</td>
                    <td className='font-mono text-small whitespace-nowrap' title={n.fingerprint ?? ''}>
                      {n.code}
                    </td>
                    <td className='text-right tabular-nums'>{n.last_seen ? `v${n.config_version}` : '-'}</td>
                    <td className='text-right tabular-nums'>{n.qps}</td>
                    <td className='text-right tabular-nums'>{fmtNumber(n.total_queries)}</td>
                    <td className='text-right tabular-nums'>{fmtNumber(n.cache_entries)}</td>
                    <td className='text-right tabular-nums' title={n.blocklists.map((b) => `${b.name}: ${b.rules}${b.error ? ` (${b.error})` : ''}`).join('\n')}>
                      {fmtNumber(n.blocklists.reduce((s, b) => s + b.rules, 0))}
                      {n.blocklists.some((b) => b.error) && <span className='badge danger ml-1.5'>!</span>}
                    </td>
                    <td className='text-small text-muted'>{timeAgo(n.last_seen)}</td>
                    <td className='text-right whitespace-nowrap'>
                      {admin && n.role !== 'controller' && (
                        <button className='btn btn-ghost btn-sm btn-icon' aria-label={`Remove ${n.name}`} title='Remove from cluster' onClick={() => setRemove(n.name)}>
                          <Trash2 />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <ProtocolsCard admin={admin} />

      <UpdatesCard admin={admin} />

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
      {update && (
        <Confirm
          title={`Update ${update.name} to v${data.target_version}?`}
          confirmLabel='Update'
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
