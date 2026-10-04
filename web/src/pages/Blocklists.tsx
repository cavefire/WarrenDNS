import { RefreshCw, ShieldCheck } from 'lucide-react';
import { api, fmtNumber, timeAgo, type Blocklist, type ListStatus } from '../api';
import { CrudCard } from '../components/Crud';
import { Field, PageHead, Toggle, errMsg, useIsAdmin, useLoad, useToast } from '../components/ui';

const SUGGESTED: [string, string][] = [
  ['StevenBlack unified hosts', 'https://raw.githubusercontent.com/StevenBlack/hosts/master/hosts'],
  ['AdGuard DNS filter', 'https://adguardteam.github.io/AdGuardSDNSFilter/Filters/filter.txt'],
  ['OISD small', 'https://small.oisd.nl/'],
  ['HaGeZi Multi NORMAL', 'https://raw.githubusercontent.com/hagezi/dns-blocklists/main/adblock/multi.txt'],
];

export default function Blocklists() {
  const admin = useIsAdmin();
  const toast = useToast();
  const { data: status, reload } = useLoad(() => api.get<ListStatus[]>('/api/blocklists/status'), [], 5000);
  const st = (id: string) => status?.find((s) => s.id === id);

  return (
    <div className='mx-auto flex w-full max-w-[1240px] flex-col gap-5'>
      <PageHead
        title='Blocklists'
        sub='Subscribed lists in hosts, AdGuard/Adblock (||domain^) or plain domain format. Every node downloads them itself and refreshes them on the schedule set in Settings.'
        actions={
          admin && (
            <button
              className='btn'
              onClick={async () => {
                try {
                  await api.post('/api/blocklists/refresh');
                  toast('Refreshing all lists on the controller; nodes refresh on their schedule');
                  setTimeout(reload, 3000);
                } catch (e) {
                  toast(errMsg(e), true);
                }
              }}
            >
              <RefreshCw /> Refresh now
            </button>
          )
        }
      />
      <CrudCard<Blocklist>
        path='/api/blocklists'
        title='Subscribed lists'
        addLabel='Add blocklist'
        label={(b) => b.name || 'blocklist'}
        blank={() => ({ id: '', name: '', url: '', enabled: true })}
        toggle={{ get: (b) => b.enabled, set: (b, v) => ({ ...b, enabled: v }) }}
        emptyIcon={<ShieldCheck />}
        emptyText={<p>No lists subscribed: only your own block rules apply. Popular choices are listed in the add dialog.</p>}
        columns={[
          { label: 'Name', render: (b) => <b>{b.name}</b> },
          {
            label: 'URL',
            render: (b) => (
              <span className='block max-w-[380px] truncate font-mono text-small' title={b.url}>
                {b.url}
              </span>
            ),
          },
          {
            label: 'Rules',
            className: 'num',
            render: (b) => {
              const s = st(b.id);
              if (!b.enabled) return <span className='text-faint'>-</span>;
              if (s?.error)
                return (
                  <span className='badge danger' title={s.error}>
                    Error
                  </span>
                );
              return s ? fmtNumber(s.rules) : <span className='text-faint'>Loading…</span>;
            },
          },
          {
            label: 'Updated',
            render: (b) => (
              <span className='text-muted text-small' title={st(b.id)?.error ?? ''}>
                {b.enabled ? timeAgo(st(b.id)?.updated_at) : ''}
              </span>
            ),
          },
        ]}
        form={(b, set) => (
          <>
            <Field label='Name'>
              <input className='input' autoFocus value={b.name} onChange={(e) => set({ name: e.target.value })} />
            </Field>
            <Field label='URL'>
              <input className='input' placeholder='https://…' value={b.url} onChange={(e) => set({ url: e.target.value })} />
            </Field>
            {!b.id && (
              <div className='flex min-w-0 flex-col gap-[5px] [&>label]:text-small [&>label]:font-semibold [&>label]:text-muted'>
                <span className='text-small font-semibold text-muted'>Suggestions</span>
                <div className='flex flex-wrap items-center gap-2.5'>
                  {SUGGESTED.map(([n, u]) => (
                    <button key={u} type='button' className='btn btn-sm' onClick={() => set({ name: n, url: u })}>
                      {n}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <Toggle checked={b.enabled} onChange={(v) => set({ enabled: v })} label='Enabled' />
          </>
        )}
      />
    </div>
  );
}
