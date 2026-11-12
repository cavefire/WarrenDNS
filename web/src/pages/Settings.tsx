import { useEffect, useId, useState, type ReactNode } from 'react';
import { api, timeAgo, type Settings, type TelemetryInfo } from '../api';
import { PrivacyPolicy } from '../components/PrivacyPolicy';
import { Card, LoadState, Modal, PageHead, ReadOnlyNotice, Toggle, errMsg, useCan, useLoad, useToast } from '../components/ui';

function Row({ label, help, children }: { label: string; help: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <div className='grid grid-cols-[minmax(220px,1fr)_minmax(260px,1.3fr)] items-start gap-6 border-b border-line-soft px-5 py-4.5 last:border-b-0 max-md:grid-cols-1 max-md:gap-3'>
      <div>
        <div className='font-semibold' id={`${id}-label`}>
          {label}
        </div>
        <div className='mt-1 text-[13px] leading-[1.45] text-muted' id={`${id}-help`}>
          {help}
        </div>
      </div>
      <div role='group' aria-labelledby={`${id}-label`} aria-describedby={`${id}-help`}>
        {children}
      </div>
    </div>
  );
}

export default function SettingsPage() {
  const { data, error, reload } = useLoad(() => api.get<Settings>('/api/settings'));
  const { data: tele, reload: reloadTele } = useLoad(() => api.get<TelemetryInfo>('/api/telemetry'));
  const [s, setS] = useState<Settings | null>(null);
  const [nets, setNets] = useState('');
  const [busy, setBusy] = useState(false);
  const [privacy, setPrivacy] = useState(false);
  const admin = useCan('cluster_admin');
  const toast = useToast();
  useEffect(() => {
    if (data) {
      setS(data);
      setNets(data.allowed_networks.join('\n'));
    }
  }, [data]);
  if (!s) return <LoadState error={error} retry={reload} what='the settings' />;
  const set = (p: Partial<Settings>) => setS({ ...s, ...p });
  const num = (key: keyof Settings, unit: string, min = 0) => (
    <div className='flex flex-wrap items-center gap-2.5'>
      <input className='input w-35' type='number' min={min} disabled={!admin} aria-label={unit} value={s[key] as number} onChange={(e) => set({ [key]: Number(e.target.value) })} />
      <span className='text-muted text-small'>{unit}</span>
    </div>
  );
  const dirty =
    JSON.stringify({
      ...s,
      allowed_networks: nets
        .split('\n')
        .map((x) => x.trim())
        .filter(Boolean),
    }) !== JSON.stringify(data);

  const save = async () => {
    setBusy(true);
    try {
      await api.put('/api/settings', {
        ...s,
        allowed_networks: nets
          .split('\n')
          .map((x) => x.trim())
          .filter(Boolean),
      });
      toast('Settings saved and applied to all nodes');
      reload();
      reloadTele();
    } catch (e) {
      toast(errMsg(e), true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className='mx-auto flex w-full max-w-310 flex-col gap-5'>
      <PageHead
        title='Settings'
        sub='Cluster-wide settings. They are replicated to every node.'
        actions={
          admin && (
            <button className='btn btn-primary' disabled={!dirty || busy} onClick={save}>
              Save changes
            </button>
          )
        }
      />
      <ReadOnlyNotice />
      <Card title='Access'>
        <Row label='Allowed networks' help='Only clients in these networks get answers; everything else is refused. Keeps the server from becoming an open resolver.'>
          <textarea className='input' rows={6} disabled={!admin} value={nets} onChange={(e) => setNets(e.target.value)} />
        </Row>
        <Row label='Rate limit' help='Queries per second per client, with a burst allowance. 0 turns it off. Loopback is never limited.'>
          <div className='flex flex-wrap items-center gap-2.5'>
            {num('rate_limit_qps', 'per second')}
            {num('rate_limit_burst', 'burst')}
          </div>
        </Row>
      </Card>

      <Card title='Blocking'>
        <Row label='Ad and tracker blocking' help='Global switch. Client rules can turn blocking off for single networks.'>
          <Toggle checked={s.blocking_enabled} disabled={!admin} onChange={(v) => set({ blocking_enabled: v })} label={s.blocking_enabled ? 'On' : 'Off'} />
        </Row>
        <Row label='Blocked answer' help='Null answers make clients fail fast without retrying other servers.'>
          <select className='input w-65 max-w-full' disabled={!admin} value={s.block_mode} onChange={(e) => set({ block_mode: e.target.value as Settings['block_mode'] })}>
            <option value='null'>0.0.0.0 / :: (null IP)</option>
            <option value='nxdomain'>NXDOMAIN (name does not exist)</option>
          </select>
        </Row>
        <Row label='Blocked answer TTL' help='How long clients cache a blocked answer.'>
          {num('blocked_ttl', 'seconds')}
        </Row>
        <Row label='List refresh' help='How often every node downloads the subscribed blocklists again.'>
          {num('blocklist_refresh_hours', 'hours', 1)}
        </Row>
      </Card>

      <Card title='Resolver'>
        <Row label='DNSSEC' help='Request DNSSEC from upstreams and pass on their validation result (AD flag). Use validating upstreams such as Cloudflare or Quad9.'>
          <Toggle checked={s.dnssec} disabled={!admin} onChange={(v) => set({ dnssec: v })} label={s.dnssec ? 'On' : 'Off'} />
        </Row>
        <Row label='Cache size' help='Maximum cached responses per node.'>
          {num('cache_size', 'entries')}
        </Row>
        <Row label='Upstream timeout' help='Time to wait for one upstream before trying the next.'>
          {num('upstream_timeout_ms', 'ms', 200)}
        </Row>
        <Row label='Forwarder negative TTL' help="Caps how long a 'name does not exist' answer from a conditional forwarder is cached, so newly joined machines resolve quickly.">
          {num('forwarder_negative_ttl', 'seconds')}
        </Row>
        <Row label='Default record TTL' help='Used for records whose TTL is Auto.'>
          {num('default_ttl', 'seconds', 1)}
        </Row>
      </Card>

      <Card title='Usage statistics'>
        <Row
          label='Send anonymous usage statistics'
          help={
            <>
              Once a day the controller sends one event per online server to the WarrenDNS statistics server ({tele?.host ?? 'tele.warrendns.net'}): role, WarrenDNS version, OS and version, kernel, the number
              of servers and anonymous ids of the cluster and the server. No names, IP addresses, configuration or queries. Nodes send nothing themselves.{' '}
              <a href='https://docs.warrendns.net/docs/telemetry' target='_blank' rel='noreferrer'>
                Details
              </a>
              {' · '}
              <a
                href='#privacy'
                onClick={(e) => {
                  e.preventDefault();
                  setPrivacy(true);
                }}
              >
                Privacy policy
              </a>
            </>
          }
        >
          <div className='flex flex-col gap-2.5'>
            <Toggle checked={s.telemetry} disabled={!admin || tele?.env_off} onChange={(v) => set({ telemetry: v })} label={s.telemetry && !tele?.env_off ? 'On' : 'Off'} />
            {tele?.env_off && <div className='text-small text-muted'>Turned off on the controller with WARREN_TELEMETRY=off.</div>}
            {tele?.enabled && tele.status.last_sent && <div className='text-small text-muted'>Last sent {timeAgo(tele.status.last_sent)}.</div>}
            {tele?.enabled && tele.status.last_error && <div className='text-small text-warn'>The last attempt failed: {tele.status.last_error}. It is tried again in an hour.</div>}
            {tele && (
              <details>
                <summary className='cursor-pointer text-small text-muted'>Show what is sent</summary>
                <pre className='mt-2 max-h-80 overflow-auto rounded border border-line bg-surface-2 p-3.5 font-mono text-xs whitespace-pre'>{JSON.stringify(tele.events, null, 2)}</pre>
              </details>
            )}
          </div>
        </Row>
      </Card>
      {privacy && (
        <Modal title='Privacy policy: usage statistics' wide onClose={() => setPrivacy(false)}>
          <PrivacyPolicy host={tele?.host ?? 'tele.warrendns.net'} />
        </Modal>
      )}
      {admin && dirty && (
        <div
          className='sticky bottom-4 z-10 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface px-5 py-3 shadow-[0_6px_20px_rgba(0,0,0,.15)]'
          role='region'
          aria-label='Unsaved changes'
        >
          <span className='font-medium'>You have unsaved changes.</span>
          <div className='flex gap-2'>
            <button
              className='btn'
              onClick={() => {
                setS(data!);
                setNets(data!.allowed_networks.join('\n'));
              }}
            >
              Discard
            </button>
            <button className='btn btn-primary' disabled={busy} onClick={save}>
              Save changes
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
