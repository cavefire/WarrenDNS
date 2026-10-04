import { Boxes } from 'lucide-react';
import { api, type Blocklist, type ClientRule } from '../api';
import { CrudCard } from '../components/Crud';
import { Field, PageHead, Toggle, useLoad } from '../components/ui';

export default function ClientRules() {
  const { data: lists } = useLoad(() => api.get<Blocklist[]>('/api/blocklists'));
  const enabledLists = lists?.filter((l) => l.enabled) ?? [];
  const pausedNow = (c: ClientRule) => c.paused_until && new Date(c.paused_until) > new Date();

  return (
    <div className='mx-auto flex w-full max-w-[1240px] flex-col gap-5'>
      <PageHead title='Client rules' sub='Change blocking for a network or a single device. The most specific matching rule wins; clients without a rule are blocked with all lists.' />
      <CrudCard<ClientRule>
        path='/api/client-rules'
        title='Client rules'
        addLabel='Add client rule'
        label={(c) => c.name || c.match || 'client rule'}
        blank={() => ({ id: '', name: '', match: '', blocking_enabled: true, blocklists: [], paused_until: null, comment: '' })}
        emptyIcon={<Boxes />}
        emptyText={
          <p>
            For example: no blocking for the server network <code>10.0.10.0/24</code>.
          </p>
        }
        columns={[
          { label: 'Name', render: (c) => <b>{c.name}</b> },
          { label: 'Network or client', render: (c) => <span className='font-mono text-small'>{c.match}</span> },
          {
            label: 'Blocking',
            render: (c) => (!c.blocking_enabled ? <span className='badge'>Off</span> : pausedNow(c) ? <span className='badge warn'>Paused</span> : <span className='badge ok'>On</span>),
          },
          {
            label: 'Lists',
            render: (c) =>
              !c.blocking_enabled ? (
                <span className='text-faint'>-</span>
              ) : c.blocklists.length === 0 ? (
                <span className='text-muted'>All lists</span>
              ) : (
                c.blocklists.map((id) => lists?.find((l) => l.id === id)?.name ?? id).join(', ')
              ),
          },
        ]}
        form={(c, set) => (
          <>
            <div className='grid gap-4 grid-cols-2 max-[1100px]:grid-cols-1'>
              <Field label='Name'>
                <input className='input' autoFocus placeholder='Servers' value={c.name} onChange={(e) => set({ name: e.target.value })} />
              </Field>
              <Field label='IP address or network'>
                <input className='input' placeholder='10.0.10.0/24' value={c.match} onChange={(e) => set({ match: e.target.value })} />
              </Field>
            </div>
            <Toggle checked={c.blocking_enabled} onChange={(v) => set({ blocking_enabled: v })} label='Block ads and trackers for these clients' />
            {c.blocking_enabled && (
              <>
                <div className='flex min-w-0 flex-col gap-[5px] [&>label]:text-small [&>label]:font-semibold [&>label]:text-muted'>
                  <span className='text-small font-semibold text-muted'>Lists that apply</span>
                  <Toggle checked={c.blocklists.length === 0} onChange={(v) => set({ blocklists: v ? [] : enabledLists.map((l) => l.id) })} label='All enabled lists' />
                  {c.blocklists.length > 0 &&
                    enabledLists.map((l) => (
                      <label key={l.id} className='flex flex-wrap items-center text-small gap-2'>
                        <input type='checkbox' checked={c.blocklists.includes(l.id)} onChange={(e) => set({ blocklists: e.target.checked ? [...c.blocklists, l.id] : c.blocklists.filter((x) => x !== l.id) })} />
                        {l.name}
                      </label>
                    ))}
                  <span className='text-xs text-faint'>Your own allow and block rules always apply.</span>
                </div>
                <Field label='Pause blocking' hint={pausedNow(c) ? `Paused until ${new Date(c.paused_until!).toLocaleString()}` : 'Temporarily turn blocking off for these clients.'}>
                  <select
                    className='input'
                    value=''
                    onChange={(e) => {
                      const m = Number(e.target.value);
                      set({ paused_until: m ? new Date(Date.now() + m * 60_000).toISOString() : null });
                    }}
                  >
                    <option value=''>{pausedNow(c) ? 'Keep current pause' : 'Not paused'}</option>
                    <option value='15'>15 minutes</option>
                    <option value='60'>1 hour</option>
                    <option value='480'>8 hours</option>
                    {pausedNow(c) && <option value='0'>Resume now</option>}
                  </select>
                </Field>
              </>
            )}
            <Field label='Comment'>
              <input className='input' value={c.comment} onChange={(e) => set({ comment: e.target.value })} />
            </Field>
          </>
        )}
      />
    </div>
  );
}
