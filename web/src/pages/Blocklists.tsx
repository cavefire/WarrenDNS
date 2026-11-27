import { cloneElement, useState, type ReactElement, type ReactNode } from 'react';
import { Badge, Button } from '@cloudflare/kumo';
import { ArrowClockwiseIcon, ShieldCheckIcon } from '@phosphor-icons/react';
import { api, fmtNumber, timeAgo, type Blocklist, type ListStatus } from '../api';
import { CrudCard } from '../components/Crud';
import { Dash, Field, Page, Toggle, errMsg, sentence, useCan, useLoad, useToast, fromStart } from '../components/ui';

const SUGGESTED: [string, string][] = [
  ['StevenBlack unified hosts', 'https://raw.githubusercontent.com/StevenBlack/hosts/master/hosts'],
  ['AdGuard DNS filter', 'https://adguardteam.github.io/AdGuardSDNSFilter/Filters/filter.txt'],
  ['OISD small', 'https://small.oisd.nl/'],
  ['HaGeZi Multi NORMAL', 'https://raw.githubusercontent.com/hagezi/dns-blocklists/main/adblock/multi.txt'],
];

// otherwise the server's "relative URL without a base" shows up
function urlError(raw: string) {
  const t = raw.trim();
  if (!t) return undefined;
  const fix = 'Enter a full URL starting with https:// or http://, e.g. https://small.oisd.nl/.';
  if (!/^https?:\/\//i.test(t)) return fix;
  try {
    return new URL(t).hostname ? undefined : fix;
  } catch {
    return fix;
  }
}

function CheckedField({ label, hint, error, children }: { label: ReactNode; hint?: ReactNode; error?: string; children: ReactElement<{ value?: string; onBlur?: () => void }> }) {
  const [left, setLeft] = useState(() => !!children.props.value);
  return (
    <Field label={label} hint={hint} error={left ? error : undefined}>
      {cloneElement(children, { onBlur: () => setLeft(true) })}
    </Field>
  );
}

export default function Blocklists() {
  const admin = useCan('cluster_admin');
  const toast = useToast();
  const { data: status, reload } = useLoad(() => api.get<ListStatus[]>('/api/blocklists/status'), [], 5000);
  const st = (id: string) => status?.find((s) => s.id === id);

  return (
    <Page
      title='Blocklists'
      sub='Subscribed lists in hosts, AdGuard/Adblock (||domain^) or plain domain format. Every node downloads them itself and refreshes them on the schedule set in Settings.'
      docs='guides/filtering'
    >
      <CrudCard<Blocklist>
        actions={
          admin && (
            <Button
              icon={<ArrowClockwiseIcon />}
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
              Refresh now
            </Button>
          )
        }
        valid={(b) => !!b.name.trim() && !!b.url.trim() && !urlError(b.url)}
        path='/api/blocklists'
        title='Subscribed lists'
        addLabel='Add blocklist'
        label={(b) => b.name || 'blocklist'}
        rowLabel={(b) => `${b.name || 'blocklist'}, ${b.url}`}
        blank={() => ({ id: '', name: '', url: '', enabled: true })}
        toggle={{ get: (b) => b.enabled, set: (b, v) => ({ ...b, enabled: v }) }}
        emptyIcon={<ShieldCheckIcon />}
        emptyText={<p>Until you add a list, only your own block rules apply. The add dialog suggests popular lists.</p>}
        columns={[
          { label: 'Name', render: (b) => <span className='font-medium'>{b.name}</span> },
          {
            label: 'URL',
            render: (b) => <span className='block max-w-95 font-mono text-sm wrap-anywhere text-kumo-subtle'>{b.url}</span>,
          },
          {
            label: 'Rules',
            className: 'tabular-nums',
            text: (b) => (b.enabled && st(b.id)?.error) || '',
            render: (b) => {
              const s = st(b.id);
              if (!b.enabled) return <Dash />;
              if (s?.error)
                return (
                  <span className='flex max-w-80 flex-col items-start gap-1'>
                    <Badge variant='error'>Error</Badge>
                    <span className='text-sm wrap-break-word text-kumo-danger'>{sentence(s.error)}</span>
                  </span>
                );
              return s ? fmtNumber(s.rules) : <span className='text-kumo-subtle'>Loading…</span>;
            },
          },
          {
            label: 'Updated',
            text: () => '',
            render: (b) => <span className='text-kumo-subtle'>{b.enabled ? timeAgo(st(b.id)?.updated_at) : <Dash />}</span>,
          },
        ]}
        form={(b, set) => (
          <>
            <Field label='Name'>
              <input className='input' autoFocus ref={fromStart} value={b.name} onChange={(e) => set({ name: e.target.value })} />
            </Field>
            <CheckedField label='URL' error={urlError(b.url)}>
              <input className='input' placeholder='https://…' value={b.url} onChange={(e) => set({ url: e.target.value })} />
            </CheckedField>
            {!b.id && (
              <div className='flex min-w-0 flex-col gap-2'>
                <span className='font-medium'>Suggestions</span>
                <div className='flex flex-wrap items-center gap-2'>
                  {SUGGESTED.map(([n, u]) => (
                    <Button key={u} type='button' size='sm' onClick={() => set({ name: n, url: u })}>
                      {n}
                    </Button>
                  ))}
                </div>
              </div>
            )}
            <Toggle checked={b.enabled} onChange={(v) => set({ enabled: v })} label='Enabled' />
          </>
        )}
      />
    </Page>
  );
}
