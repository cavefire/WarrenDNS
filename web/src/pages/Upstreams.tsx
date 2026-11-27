import { cloneElement, useState, type ReactElement, type ReactNode } from 'react';
import { Badge, Select } from '@cloudflare/kumo';
import { NetworkIcon } from '@phosphor-icons/react';
import type { Upstream } from '../api';
import { CrudCard } from '../components/Crud';
import { Field, Page, Toggle, wholeNumber, fromStart } from '../components/ui';

const PROTOCOLS: Record<Upstream['protocol'], string> = {
  https: 'DoH (DNS-over-HTTPS)',
  tls: 'DoT (DNS-over-TLS)',
  udp: 'UDP (plain DNS)',
  tcp: 'TCP (plain DNS)',
};

// e2e test looks for "UDP"
const PROTOCOL_ITEMS = [
  { value: 'https', label: 'DoH (DNS-over-HTTPS)' },
  { value: 'tls', label: 'DoT (DNS-over-TLS)' },
  { value: 'udp', label: 'UDP (plain DNS)' },
  { value: 'tcp', label: 'TCP (plain DNS)' },
] as const;

const ADDRESS_HINT: Record<Upstream['protocol'], [string, string]> = {
  https: ['https://1.1.1.1/dns-query', 'Full DoH URL. An IP address in the URL avoids a bootstrap lookup.'],
  tls: ['9.9.9.9:853', 'IP address and port (853 by default).'],
  udp: ['192.168.1.1', 'IP address, optionally with :port.'],
  tcp: ['192.168.1.1', 'IP address, optionally with :port.'],
};

const MIN_PRIORITY = 0;
const MAX_PRIORITY = 9999;

const priorityError = (raw: string) => wholeNumber(raw, { min: MIN_PRIORITY, max: MAX_PRIORITY });

// avoids the server's "relative URL without a base" error
function dohError(raw: string) {
  const t = raw.trim();
  if (!t) return undefined;
  const fix = 'Enter a full URL starting with https://, e.g. https://1.1.1.1/dns-query.';
  if (!/^https:\/\//i.test(t)) return fix;
  try {
    return new URL(t).hostname ? undefined : fix;
  } catch {
    return fix;
  }
}

function serverNameError(raw: string) {
  const t = raw.trim().replace(/\.$/, '');
  if (!t) return undefined;
  return /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i.test(t) ? undefined : 'Enter a host name such as dns.quad9.net.';
}

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

function isIpv6(s: string) {
  if (!s.includes(':') || !/^[0-9a-f:.]+$/i.test(s)) return false;
  try {
    new URL(`http://[${s}]/`);
    return true;
  } catch {
    return false;
  }
}

// same rule as the server, IPv6 in brackets if there's a port
function ipPortError(raw: string) {
  const t = raw.trim();
  if (!t) return undefined;
  const msg = 'Enter an IP address, optionally with a port from 1 to 65535, e.g. 192.168.1.1:53 or [2606:4700::1111]:53.';
  let host = t;
  let port: string | undefined;
  const bracketed = /^\[([^\]]+)\]:(\d+)$/.exec(t);
  if (bracketed) [, host, port] = bracketed;
  else if (!isIpv6(t)) {
    const v4 = /^([^:]+):(\d+)$/.exec(t);
    if (v4) [, host, port] = v4;
  }
  if (bracketed ? !isIpv6(host) : !IPV4.test(host) && !isIpv6(host)) return msg;
  if (port !== undefined && !(Number(port) >= 1 && Number(port) <= 65535)) return msg;
  return undefined;
}

const addressError = (u: Upstream) => (u.protocol === 'https' ? dohError(u.address) : ipPortError(u.address));
const tlsNameError = (u: Upstream) => (u.protocol === 'tls' ? serverNameError(u.server_name) : undefined);

function CheckedField({ label, hint, error, children }: { label: ReactNode; hint?: ReactNode; error?: string; children: ReactElement<{ value?: string; onBlur?: () => void }> }) {
  const [left, setLeft] = useState(() => !!children.props.value);
  return (
    <Field label={label} hint={hint} error={left ? error : undefined}>
      {cloneElement(children, { onBlur: () => setLeft(true) })}
    </Field>
  );
}

function PriorityField({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const [raw, setRaw] = useState(Number.isFinite(value) ? String(value) : '');
  const error = priorityError(raw);
  return (
    <Field label='Priority' hint='Lower is tried first.' error={error}>
      <input
        className='input'
        type='number'
        inputMode='numeric'
        min={MIN_PRIORITY}
        max={MAX_PRIORITY}
        step={1}
        value={raw}
        onChange={(e) => {
          setRaw(e.target.value);
          // NaN goes out as null and the server refuses it
          onChange(priorityError(e.target.value) ? NaN : Number(e.target.value));
        }}
      />
    </Field>
  );
}

export default function Upstreams() {
  return (
    <Page
      title='Upstream resolvers'
      sub='Names that are not local, not blocked and not forwarded are resolved here. The enabled upstream with the lowest priority is used; the next one takes over when it fails.'
      docs='guides/upstreams-and-forwarding'
    >
      <CrudCard<Upstream>
        valid={(u) => !!u.name.trim() && !!u.address.trim() && Number.isFinite(u.priority) && !addressError(u) && (u.protocol !== 'tls' || (!!u.server_name.trim() && !tlsNameError(u)))}
        path='/api/upstreams'
        title='Upstreams'
        addLabel='Add upstream'
        label={(u) => u.name || 'upstream'}
        rowLabel={(u) => `${u.name || 'upstream'}, ${u.address}`}
        blank={() => ({ id: '', name: '', protocol: 'https', address: '', server_name: '', priority: 30, enabled: true })}
        toggle={{ get: (u) => u.enabled, set: (u, v) => ({ ...u, enabled: v }) }}
        emptyIcon={<NetworkIcon />}
        emptyText={<p>Add a resolver such as Cloudflare or Quad9. Without an upstream, only local zones and forwarders answer.</p>}
        columns={[
          { label: 'Priority', width: 80, render: (u) => u.priority, className: 'tabular-nums' },
          { label: 'Name', render: (u) => <span className='font-medium'>{u.name}</span> },
          { label: 'Protocol', render: (u) => <Badge variant={u.protocol === 'https' || u.protocol === 'tls' ? 'success' : 'secondary'}>{PROTOCOLS[u.protocol]}</Badge> },
          {
            label: 'Address',
            render: (u) => (
              <span className='font-mono text-sm'>
                {u.address}
                {u.server_name && <span className='text-kumo-subtle'> ({u.server_name})</span>}
              </span>
            ),
          },
        ]}
        form={(u, set) => (
          <>
            <Field label='Name'>
              <input className='input' autoFocus ref={fromStart} placeholder='Cloudflare' value={u.name} onChange={(e) => set({ name: e.target.value })} />
            </Field>
            <div className='grid grid-cols-2 gap-4 max-sm:grid-cols-1'>
              <Select
                label='Protocol'
                className='w-full'
                value={u.protocol}
                onValueChange={(v: Upstream['protocol'] | null) => {
                  if (!v) return;
                  set(v === 'tls' ? { protocol: v } : { protocol: v, server_name: '' });
                }}
                items={PROTOCOL_ITEMS}
              />
              <PriorityField value={u.priority} onChange={(priority) => set({ priority })} />
            </div>
            <CheckedField label='Address' hint={ADDRESS_HINT[u.protocol][1]} error={addressError(u)}>
              <input className='input' placeholder={ADDRESS_HINT[u.protocol][0]} value={u.address} onChange={(e) => set({ address: e.target.value })} />
            </CheckedField>
            {u.protocol === 'tls' && (
              <CheckedField label='TLS server name' hint="Name in the server's certificate, e.g. dns.quad9.net." error={tlsNameError(u)}>
                <input className='input' value={u.server_name} onChange={(e) => set({ server_name: e.target.value })} />
              </CheckedField>
            )}
            <Toggle checked={u.enabled} onChange={(v) => set({ enabled: v })} label='Enabled' />
          </>
        )}
      />
    </Page>
  );
}
