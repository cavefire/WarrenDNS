import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Badge, Button, DropdownMenu, LayerCard, LinkButton, Table } from '@cloudflare/kumo';
import { CaretDownIcon, CheckIcon, ClockIcon, PauseIcon, PlayIcon } from '@phosphor-icons/react';
import { api, fmtNumber, fmtPercent, type Settings, type Stats } from '../api';
import QueryChart, { SERIES } from '../components/QueryChart';
import { Card, Dash, LoadState, Page, errMsg, useCan, useLoad, useToast } from '../components/ui';

function TopList({ title, empty, items, blocked, link }: { title: string; empty: string; items: [string, number][]; blocked?: boolean; link: (k: string) => string }) {
  const max = Math.max(1, ...items.map(([, n]) => n));
  return (
    <Card title={title} flush>
      <div className='flex flex-col py-2'>
        {items.length === 0 && <div className='px-4 py-3 text-kumo-subtle'>{empty}</div>}
        {items.map(([k, n]) => (
          <div key={k} className='relative flex justify-between gap-3 px-4 py-1.75'>
            <span
              className='absolute inset-y-0.75 left-0 rounded-r'
              style={{ width: `${(n / max) * 100}%`, background: `color-mix(in oklch, ${blocked ? SERIES.blocked : SERIES.allowed} ${blocked ? 15 : 12}%, transparent)` }}
            />
            <span className='relative min-w-0 truncate'>
              <Link to={link(k)} title={k}>
                {k}
              </Link>
            </span>
            <span className='relative text-kumo-subtle tabular-nums'>{fmtNumber(n)}</span>
          </div>
        ))}
      </div>
    </Card>
  );
}

function plural(n: number, one: string, many = `${one}s`) {
  return `${fmtNumber(n)} ${n === 1 ? one : many}`;
}

function Stat({ label, value, children }: { label: string; value: ReactNode; children: ReactNode }) {
  return (
    <LayerCard className='h-full'>
      <LayerCard.Secondary className='py-2.5 font-medium text-kumo-subtle'>{label}</LayerCard.Secondary>
      <LayerCard.Primary className='flex-1 gap-1 px-4 py-3.5'>
        <div className='text-3xl font-semibold tracking-tight tabular-nums'>{value}</div>
        <div className='text-sm text-kumo-subtle'>{children}</div>
      </LayerCard.Primary>
    </LayerCard>
  );
}

function BlockingControl({ stats, reload }: { stats: Stats; reload: () => void }) {
  const admin = useCan('cluster_admin');
  const toast = useToast();
  const paused = stats.blocking_paused_until && new Date(stats.blocking_paused_until) > new Date();
  const pause = async (minutes: number) => {
    try {
      await api.post<Settings>('/api/blocking/pause', { minutes });
      toast(minutes ? `Blocking paused for ${minutes < 60 ? `${minutes} minutes` : '1 hour'} on all nodes` : 'Blocking resumed');
      reload();
    } catch (e) {
      toast(errMsg(e), true);
    }
  };
  if (!stats.blocking_enabled)
    return (
      <Badge variant='warning' appearance='dot'>
        Blocking disabled in settings
      </Badge>
    );
  if (!admin)
    return paused ? (
      <Badge variant='warning' appearance='dot'>
        Blocking paused
      </Badge>
    ) : null;
  return paused ? (
    <>
      <Badge variant='warning' appearance='dot'>
        Paused until {new Date(stats.blocking_paused_until!).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
      </Badge>
      <Button icon={<PlayIcon />} onClick={() => pause(0)}>
        Resume blocking
      </Button>
    </>
  ) : (
    <DropdownMenu>
      <DropdownMenu.Trigger
        render={
          <Button icon={<PauseIcon />}>
            Pause blocking <CaretDownIcon className='text-kumo-subtle' />
          </Button>
        }
      />
      <DropdownMenu.Content align='end'>
        {[5, 30, 60].map((m) => (
          <DropdownMenu.Item key={m} onClick={() => pause(m)}>
            {m < 60 ? `${m} minutes` : '1 hour'}
          </DropdownMenu.Item>
        ))}
      </DropdownMenu.Content>
    </DropdownMenu>
  );
}

const RANGES = [
  { value: 1, label: 'Last hour' },
  { value: 6, label: 'Last 6 hours' },
  { value: 24, label: 'Last 24 hours' },
];

function RangeMenu({ hours, onChange }: { hours: number; onChange: (h: number) => void }) {
  const current = RANGES.find((r) => r.value === hours) ?? RANGES[RANGES.length - 1];
  return (
    <DropdownMenu>
      <DropdownMenu.Trigger
        render={
          <Button icon={<ClockIcon />} aria-label={`Time range: ${current.label}`}>
            {current.label} <CaretDownIcon className='text-kumo-subtle' />
          </Button>
        }
      />
      <DropdownMenu.Content align='end'>
        <DropdownMenu.RadioGroup value={hours} onValueChange={(v: number) => onChange(v)}>
          {RANGES.map((r) => (
            <DropdownMenu.RadioItem key={r.value} value={r.value} closeOnClick>
              <span className='flex-1 pr-4'>{r.label}</span>
              <DropdownMenu.RadioItemIndicator>
                <CheckIcon size={14} />
              </DropdownMenu.RadioItemIndicator>
            </DropdownMenu.RadioItem>
          ))}
        </DropdownMenu.RadioGroup>
      </DropdownMenu.Content>
    </DropdownMenu>
  );
}

function Health({ up }: { up: boolean }) {
  return up ? (
    <Badge variant='success' appearance='dot'>
      Healthy
    </Badge>
  ) : (
    <Badge variant='error' appearance='dot'>
      Failing
    </Badge>
  );
}

// server sends forwarders as "corp.lan -> 10.0.0.1:53", UI uses →
const arrow = (name: string) => name.replaceAll(' -> ', ' → ');
const latency = (u: Stats['upstreams'][number]) => (u.queries ? `${u.latency_ms.toFixed(1)} ms` : null);

export default function Dashboard() {
  const [hours, setHours] = useState(24);
  const { data: s, error, reload } = useLoad(() => api.get<Stats>(`/api/stats?hours=${hours}`), [hours], 10_000);
  return (
    <Page
      title='Overview'
      sub='Traffic, blocking and health for the whole cluster.'
      docs='first-steps'
      actions={
        <>
          {s && <BlockingControl stats={s} reload={reload} />}
          <RangeMenu hours={hours} onChange={setHours} />
        </>
      }
    >
      {!s ? (
        <LoadState error={error} retry={reload} what='the statistics' />
      ) : (
        <>
          <div className='grid grid-cols-4 gap-4 max-[1100px]:grid-cols-2'>
            <Stat label='Total queries' value={fmtNumber(s.total)}>
              {s.qps} queries/s right now
            </Stat>
            <Stat label='Blocked' value={fmtPercent(s.block_rate)}>
              {plural(s.blocked, 'query', 'queries')} · {plural(s.blocklist_rules, 'list rule')}
            </Stat>
            <Stat label='Cache hit rate' value={fmtPercent(s.cache_hit_rate)}>
              of recursive lookups
            </Stat>
            <Stat
              label='Nodes online'
              value={
                <>
                  {s.nodes_online} <span className='text-lg font-normal text-kumo-subtle'>/ {s.nodes_total}</span>
                </>
              }
            >
              <Link to='/nodes'>Show nodes</Link> · <Link to='/zones'>{plural(s.zones, 'zone')}</Link>
            </Stat>
          </div>
          <Card title='Queries'>
            <QueryChart series={s.series} hours={s.hours} />
          </Card>
          <div className='grid grid-cols-3 gap-4 max-[1100px]:grid-cols-1'>
            <TopList title='Top domains' empty='No queries in this time range.' items={s.top_domains} link={(k) => `/querylog?q=${encodeURIComponent(k)}`} />
            <TopList title='Top blocked domains' empty='No blocked queries in this time range.' items={s.top_blocked} blocked link={(k) => `/querylog?q=${encodeURIComponent(k)}&status=blocked`} />
            <TopList title='Top clients' empty='No clients in this time range.' items={s.top_clients} link={(k) => `/querylog?client=${encodeURIComponent(k)}`} />
          </div>
          <Card
            title='Upstream and forwarder health'
            docs='guides/upstreams-and-forwarding'
            flush
            actions={
              <LinkButton href='/upstreams' variant='secondary' size='sm'>
                Manage upstreams
              </LinkButton>
            }
          >
            {s.upstreams.length === 0 ? (
              <div className='px-4 py-3 text-kumo-subtle'>No upstreams or forwarders used yet.</div>
            ) : (
              <>
                <div className='flex flex-col md:hidden'>
                  {s.upstreams.map((u) => (
                    <div key={u.name} className='flex flex-col gap-1.5 border-b border-kumo-fill px-4 py-3 last:border-b-0'>
                      <div className='flex items-center justify-between gap-3'>
                        <span className='min-w-0 font-medium wrap-anywhere'>{arrow(u.name)}</span>
                        <Health up={u.up} />
                      </div>
                      <div className='text-sm text-kumo-subtle tabular-nums'>
                        {latency(u) ?? '—'} · {plural(u.queries, 'query', 'queries')} · {plural(u.errors, 'error')}
                      </div>
                    </div>
                  ))}
                </div>
                <div className='overflow-x-auto max-md:hidden'>
                  <Table>
                    <Table.Header>
                      <Table.Row>
                        <Table.Head>Server</Table.Head>
                        <Table.Head className='w-36'>Status</Table.Head>
                        <Table.Head className='w-32 text-right'>Avg. latency</Table.Head>
                        <Table.Head className='w-28 text-right'>Queries</Table.Head>
                        <Table.Head className='w-28 text-right'>Errors</Table.Head>
                      </Table.Row>
                    </Table.Header>
                    <Table.Body>
                      {s.upstreams.map((u) => (
                        <Table.Row key={u.name}>
                          <Table.Cell>{arrow(u.name)}</Table.Cell>
                          <Table.Cell>
                            <Health up={u.up} />
                          </Table.Cell>
                          <Table.Cell className='text-right tabular-nums'>{latency(u) ?? <Dash />}</Table.Cell>
                          <Table.Cell className='text-right tabular-nums'>{fmtNumber(u.queries)}</Table.Cell>
                          <Table.Cell className='text-right tabular-nums'>{fmtNumber(u.errors)}</Table.Cell>
                        </Table.Row>
                      ))}
                    </Table.Body>
                  </Table>
                </div>
              </>
            )}
          </Card>
        </>
      )}
    </Page>
  );
}
