import { Network } from 'lucide-react';
import type { Upstream } from '../api';
import { CrudCard } from '../components/Crud';
import { Field, PageHead, Toggle } from '../components/ui';

const PROTOCOLS: Record<Upstream['protocol'], string> = {
  https: 'DNS-over-HTTPS',
  tls: 'DNS-over-TLS',
  udp: 'Plain DNS (UDP)',
  tcp: 'Plain DNS (TCP)',
};

const ADDRESS_HINT: Record<Upstream['protocol'], [string, string]> = {
  https: ['https://1.1.1.1/dns-query', 'Full DoH URL. An IP address in the URL avoids a bootstrap lookup.'],
  tls: ['9.9.9.9:853', 'IP address and port (853 by default).'],
  udp: ['192.168.1.1', 'IP address, optionally with :port.'],
  tcp: ['192.168.1.1', 'IP address, optionally with :port.'],
};

export default function Upstreams() {
  return (
    <div className='mx-auto flex w-full max-w-[1240px] flex-col gap-5'>
      <PageHead
        title='Upstream resolvers'
        sub='Names that are not local, not blocked and not forwarded are resolved here. The enabled upstream with the lowest priority is used; the next one takes over when it fails.'
      />
      <CrudCard<Upstream>
        path='/api/upstreams'
        title='Upstreams'
        addLabel='Add upstream'
        label={(u) => u.name || 'upstream'}
        blank={() => ({ id: '', name: '', protocol: 'https', address: '', server_name: '', priority: 30, enabled: true })}
        toggle={{ get: (u) => u.enabled, set: (u, v) => ({ ...u, enabled: v }) }}
        emptyIcon={<Network />}
        emptyText={<p>Without an upstream only local zones and forwarders answer.</p>}
        columns={[
          { label: 'Priority', width: 80, render: (u) => u.priority, className: 'num' },
          { label: 'Name', render: (u) => <b>{u.name}</b> },
          { label: 'Protocol', render: (u) => <span className={`badge ${u.protocol === 'https' || u.protocol === 'tls' ? 'ok' : ''}`}>{PROTOCOLS[u.protocol]}</span> },
          {
            label: 'Address',
            render: (u) => (
              <span className='font-mono text-small'>
                {u.address}
                {u.server_name && <span className='text-faint'> ({u.server_name})</span>}
              </span>
            ),
          },
        ]}
        form={(u, set) => (
          <>
            <Field label='Name'>
              <input className='input' autoFocus placeholder='Cloudflare' value={u.name} onChange={(e) => set({ name: e.target.value })} />
            </Field>
            <div className='grid gap-4 grid-cols-2 max-[1100px]:grid-cols-1'>
              <Field label='Protocol'>
                <select className='input' value={u.protocol} onChange={(e) => set({ protocol: e.target.value as Upstream['protocol'] })}>
                  {Object.entries(PROTOCOLS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label='Priority' hint='Lower is tried first.'>
                <input className='input' type='number' value={u.priority} onChange={(e) => set({ priority: Number(e.target.value) })} />
              </Field>
            </div>
            <Field label='Address' hint={ADDRESS_HINT[u.protocol][1]}>
              <input className='input' placeholder={ADDRESS_HINT[u.protocol][0]} value={u.address} onChange={(e) => set({ address: e.target.value })} />
            </Field>
            {u.protocol === 'tls' && (
              <Field label='TLS server name' hint="Name in the server's certificate, e.g. dns.quad9.net.">
                <input className='input' value={u.server_name} onChange={(e) => set({ server_name: e.target.value })} />
              </Field>
            )}
            <Toggle checked={u.enabled} onChange={(v) => set({ enabled: v })} label='Enabled' />
          </>
        )}
      />
    </div>
  );
}
