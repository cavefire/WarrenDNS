import { ArrowsLeftRightIcon } from '@phosphor-icons/react';
import type { Forwarder } from '../api';
import { CrudCard } from '../components/Crud';
import { Dash, Field, Notice, Page, Toggle, fromStart } from '../components/ui';

export default function Forwarders() {
  return (
    <Page
      title='Conditional forwarding'
      sub='Send a domain and all of its subdomains to dedicated servers, for example the Active Directory domain controllers. A forwarder for a subdomain of a local zone wins over the zone. Servers are tried in order; a failing server is skipped for 15 seconds.'
      docs='guides/upstreams-and-forwarding'
    >
      <Notice>
        For Active Directory, add the AD domain (e.g. <code>corp.example.com</code>), <code>_msdcs.corp.example.com</code> if it is a separate zone, and the reverse zones of your networks. Then point the domain
        controllers' own DNS forwarder at the cluster nodes.
      </Notice>
      <CrudCard<Forwarder>
        valid={(f) => !!f.domain.trim() && (Array.isArray(f.servers) ? f.servers.length > 0 : !!String(f.servers).trim())}
        path='/api/forwarders'
        title='Forwarders'
        addLabel='Add forwarder'
        label={(f) => f.domain || 'forwarder'}
        blank={() => ({ id: '', domain: '', servers: [], enabled: true, comment: '' })}
        toggle={{ get: (f) => f.enabled, set: (f, v) => ({ ...f, enabled: v }) }}
        emptyIcon={<ArrowsLeftRightIcon />}
        emptyText={<p>Add a forwarder to resolve names that another DNS server owns.</p>}
        columns={[
          { label: 'Domain', render: (f) => <span className='font-medium'>{f.domain}</span> },
          { label: 'Servers', render: (f) => <span className='font-mono text-sm'>{f.servers.join(', ')}</span> },
          { label: 'Comment', render: (f) => (f.comment ? <span className='text-kumo-subtle'>{f.comment}</span> : <Dash />) },
        ]}
        form={(f, set) => (
          <>
            <Field label='Domain' hint='All names under this domain are forwarded.'>
              <input className='input' autoFocus ref={fromStart} placeholder='corp.example.com' value={f.domain} onChange={(e) => set({ domain: e.target.value })} />
            </Field>
            <Field label='Servers' hint='One IP address per line, optionally with :port. Tried in order.'>
              <textarea className='input' rows={3} placeholder={'10.0.0.10\n10.0.0.11'} value={f.servers.join('\n')} onChange={(e) => set({ servers: e.target.value.split('\n').map((s) => s.trim()) })} />
            </Field>
            <Field label='Comment' optional>
              <input className='input' value={f.comment} onChange={(e) => set({ comment: e.target.value })} />
            </Field>
            <Toggle checked={f.enabled} onChange={(v) => set({ enabled: v })} label='Enabled' />
          </>
        )}
      />
    </Page>
  );
}
