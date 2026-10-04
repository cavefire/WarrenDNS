import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Pause, Play } from 'lucide-react';
import { api, fmtNumber, fmtPercent, type Settings, type Stats } from '../api';
import QueryChart from '../components/QueryChart';
import { Card, LoadState, PageHead, errMsg, useIsAdmin, useLoad, useToast } from '../components/ui';

function TopList({ title, items, blocked, link }: { title: string; items: [string, number][]; blocked?: boolean; link: (k: string) => string }) {
  const max = Math.max(1, ...items.map(([, n]) => n));
  return (
    <Card title={title}>
      <div className='flex flex-col py-2'>
        {items.length === 0 && <div className='text-muted text-small py-3 px-5'>No data yet.</div>}
        {items.map(([k, n]) => (
          <div key={k} className='relative flex justify-between gap-3 px-5 py-[7px] text-[13px] [&>span]:relative [&>span]:z-1'>
            <span className={`absolute! top-[3px] bottom-[3px] left-0 z-0! rounded-r ${blocked ? 'bg-accent-soft' : 'bg-primary-soft'}`} style={{ width: `${(n / max) * 100}%` }} />
            <span className='truncate'>
              <Link to={link(k)}>{k}</Link>
            </span>
            <span className='text-muted tabular-nums'>{fmtNumber(n)}</span>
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
    <div className='rounded-lg border border-line bg-surface px-5 py-4 shadow-card'>
      <div className='text-[13px] text-muted'>{label}</div>
      <div className='mt-1.5 text-[26px] font-semibold tracking-[-0.01em] tabular-nums'>{value}</div>
      <div className='mt-0.5 text-small text-faint'>{children}</div>
    </div>
  );
}

function BlockingControl({ stats, reload }: { stats: Stats; reload: () => void }) {
  const admin = useIsAdmin();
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
  if (!stats.blocking_enabled) return <span className='badge warn'>Blocking disabled in settings</span>;
  if (!admin) return paused ? <span className='badge warn'>Blocking paused</span> : null;
  return paused ? (
    <div className='flex flex-wrap items-center gap-2.5'>
      <span className='badge warn'>Paused until {new Date(stats.blocking_paused_until!).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
      <button className='btn' onClick={() => pause(0)}>
        <Play /> Resume blocking
      </button>
    </div>
  ) : (
    <div className='flex flex-wrap items-center gap-2.5'>
      <span className='text-muted text-small'>Pause blocking:</span>
      {[5, 30, 60].map((m) => (
        <button key={m} className='btn' onClick={() => pause(m)}>
          <Pause /> {m < 60 ? `${m} min` : '1 hour'}
        </button>
      ))}
    </div>
  );
}

export default function Dashboard() {
  const [hours, setHours] = useState(24);
  const { data: s, error, reload } = useLoad(() => api.get<Stats>(`/api/stats?hours=${hours}`), [hours], 10_000);
  if (!s) return <LoadState error={error} retry={reload} what='the statistics' />;
  return (
    <div className='mx-auto flex w-full max-w-[1240px] flex-col gap-5'>
      <PageHead
        title='Overview'
        sub='Traffic, blocking and health for the whole cluster.'
        actions={
          <>
            <BlockingControl stats={s} reload={reload} />
            <select className='input w-[150px]' value={hours} onChange={(e) => setHours(Number(e.target.value))} aria-label='Time range'>
              <option value={1}>Last hour</option>
              <option value={6}>Last 6 hours</option>
              <option value={24}>Last 24 hours</option>
            </select>
          </>
        }
      />
      <div className='grid grid-cols-4 gap-4 max-[1100px]:grid-cols-2 max-sm:grid-cols-1'>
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
              {s.nodes_online} <span className='text-[16px] text-muted'>/ {s.nodes_total}</span>
            </>
          }
        >
          <Link to='/nodes'>Show nodes</Link> · <Link to='/zones'>{plural(s.zones, 'zone')}</Link>
        </Stat>
      </div>
      <Card title='Queries'>
        <div className='p-5'>
          <QueryChart series={s.series} hours={s.hours} />
        </div>
      </Card>
      <div className='grid gap-4 grid-cols-3 max-[1100px]:grid-cols-1'>
        <TopList title='Top domains' items={s.top_domains} link={(k) => `/querylog?q=${encodeURIComponent(k)}`} />
        <TopList title='Top blocked domains' items={s.top_blocked} blocked link={(k) => `/querylog?q=${encodeURIComponent(k)}&status=blocked`} />
        <TopList title='Top clients' items={s.top_clients} link={(k) => `/querylog?client=${encodeURIComponent(k)}`} />
      </div>
      <Card
        title='Upstream and forwarder health'
        actions={
          <Link to='/upstreams' className='text-small'>
            Manage upstreams
          </Link>
        }
      >
        <div className='overflow-x-auto'>
          <table className='tbl'>
            <thead>
              <tr>
                <th>Server</th>
                <th>Status</th>
                <th className='text-right tabular-nums'>Avg. latency</th>
                <th className='text-right tabular-nums'>Queries</th>
                <th className='text-right tabular-nums'>Errors</th>
              </tr>
            </thead>
            <tbody>
              {s.upstreams.map((u) => (
                <tr key={u.name} className='hover:bg-[#fafbfc]'>
                  <td>{u.name}</td>
                  <td>
                    {u.up ? (
                      <span className='inline-flex items-center gap-1.5 text-[13px] font-medium'>
                        <span className='dot ok' />
                        Healthy
                      </span>
                    ) : (
                      <span className='inline-flex items-center gap-1.5 text-[13px] font-medium'>
                        <span className='dot danger' />
                        Failing
                      </span>
                    )}
                  </td>
                  <td className='text-right tabular-nums'>{u.queries ? `${u.latency_ms.toFixed(1)} ms` : '-'}</td>
                  <td className='text-right tabular-nums'>{fmtNumber(u.queries)}</td>
                  <td className='text-right tabular-nums'>{fmtNumber(u.errors)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
