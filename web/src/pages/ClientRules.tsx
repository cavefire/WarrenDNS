import { useState } from 'react';
import { Badge, Checkbox, Select } from '@cloudflare/kumo';
import { DevicesIcon } from '@phosphor-icons/react';
import { api, type Blocklist, type ClientRule } from '../api';
import { CrudCard } from '../components/Crud';
import { Dash, Field, Page, Toggle, useLoad, fromStart } from '../components/ui';

const pausedNow = (c: ClientRule) => !!c.paused_until && new Date(c.paused_until) > new Date();

const PAUSES: [string, string][] = [
  ['15', '15 minutes'],
  ['60', '1 hour'],
  ['480', '8 hours'],
];

function PauseField({ rule, onChange }: { rule: ClientRule; onChange: (paused_until: string | null) => void }) {
  const [initial] = useState(() => ({ paused: pausedNow(rule), until: rule.paused_until }));
  const [choice, setChoice] = useState('keep');
  const minutes = Number(choice);
  const hint =
    choice === 'resume'
      ? 'Blocking resumes when you save.'
      : minutes
        ? `Blocking pauses for ${PAUSES.find(([m]) => m === choice)?.[1]} from now when you save.`
        : initial.paused
          ? `Paused until ${new Date(initial.until!).toLocaleString()}.`
          : 'Temporarily turn blocking off for these clients.';
  return (
    <Select
      label='Pause blocking'
      description={hint}
      className='w-full'
      value={choice}
      onValueChange={(v: string | null) => {
        if (!v) return;
        setChoice(v);
        const m = Number(v);
        onChange(v === 'keep' ? initial.until : m ? new Date(Date.now() + m * 60_000).toISOString() : null);
      }}
      items={[
        { value: 'keep', label: initial.paused ? 'Keep current pause' : 'Not paused' },
        ...PAUSES.map(([value, label]) => ({ value, label })),
        ...(initial.paused ? [{ value: 'resume', label: 'Resume now' }] : []),
      ]}
    />
  );
}

export default function ClientRules() {
  const { data: lists } = useLoad(() => api.get<Blocklist[]>('/api/blocklists'));
  const enabledLists = lists?.filter((l) => l.enabled) ?? [];

  return (
    <Page title='Client rules' sub='Change blocking for a network or a single device. The most specific matching rule wins; clients without a rule are blocked with all lists.' docs='guides/filtering'>
      <CrudCard<ClientRule>
        valid={(r) => !!r.name.trim() && !!r.match.trim()}
        path='/api/client-rules'
        title='Client rules'
        addLabel='Add client rule'
        label={(c) => c.name || c.match || 'client rule'}
        rowLabel={(c) => (c.name && c.match ? `${c.name}, ${c.match}` : c.name || c.match || 'client rule')}
        blank={() => ({ id: '', name: '', match: '', blocking_enabled: true, blocklists: [], paused_until: null, comment: '' })}
        emptyIcon={<DevicesIcon />}
        emptyText={
          <p>
            Add a rule to change blocking for a network or a device, for example no blocking for the server network <code>10.0.10.0/24</code>.
          </p>
        }
        columns={[
          { label: 'Name', render: (c) => <span className='font-medium'>{c.name}</span> },
          { label: 'Network or client', render: (c) => <span className='font-mono text-sm'>{c.match}</span> },
          {
            label: 'Blocking',
            render: (c) =>
              !c.blocking_enabled ? (
                <Badge variant='neutral' appearance='dot'>
                  Off
                </Badge>
              ) : pausedNow(c) ? (
                <Badge variant='warning' appearance='dot'>
                  Paused
                </Badge>
              ) : (
                <Badge variant='success' appearance='dot'>
                  On
                </Badge>
              ),
          },
          {
            label: 'Lists',
            render: (c) =>
              !c.blocking_enabled ? <Dash /> : c.blocklists.length === 0 ? <span className='text-kumo-subtle'>All lists</span> : c.blocklists.map((id) => lists?.find((l) => l.id === id)?.name ?? id).join(', '),
          },
        ]}
        form={(c, set) => (
          <>
            <div className='grid grid-cols-2 gap-4 max-sm:grid-cols-1'>
              <Field label='Name'>
                <input className='input' autoFocus ref={fromStart} placeholder='Servers' value={c.name} onChange={(e) => set({ name: e.target.value })} />
              </Field>
              <Field label='IP address or network'>
                <input className='input' placeholder='10.0.10.0/24' value={c.match} onChange={(e) => set({ match: e.target.value })} />
              </Field>
            </div>
            <Toggle checked={c.blocking_enabled} onChange={(v) => set({ blocking_enabled: v })} label='Block ads and trackers for these clients' />
            {c.blocking_enabled && (
              <>
                <div className='flex min-w-0 flex-col gap-2'>
                  <span className='font-medium'>Lists that apply</span>
                  <Toggle checked={c.blocklists.length === 0} onChange={(v) => set({ blocklists: v ? [] : enabledLists.map((l) => l.id) })} label='All enabled lists' />
                  {c.blocklists.length > 0 &&
                    enabledLists.map((l) => (
                      <Checkbox
                        key={l.id}
                        label={l.name}
                        checked={c.blocklists.includes(l.id)}
                        onCheckedChange={(v: boolean) => set({ blocklists: v ? [...c.blocklists, l.id] : c.blocklists.filter((x) => x !== l.id) })}
                      />
                    ))}
                  <span className='text-sm text-kumo-subtle'>Your own allow and block rules always apply.</span>
                </div>
                <PauseField rule={c} onChange={(paused_until) => set({ paused_until })} />
              </>
            )}
            <Field label='Comment' optional>
              <input className='input' value={c.comment} onChange={(e) => set({ comment: e.target.value })} />
            </Field>
          </>
        )}
      />
    </Page>
  );
}
