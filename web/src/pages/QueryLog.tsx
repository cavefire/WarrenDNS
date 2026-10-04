import { Fragment, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Activity, Pause, Play, Search } from 'lucide-react';
import { api, type LogEntry } from '../api';
import { Empty, LoadState, PageHead, sentence, useLoad } from '../components/ui';

const STATUS_BADGE: Record<string, string> = {
  blocked: 'danger',
  local: 'info',
  cached: 'ok',
  forwarded: 'accent',
  upstream: '',
  refused: 'warn',
  error: 'warn',
};

export default function QueryLog() {
  const [params, setParams] = useSearchParams();
  const [live, setLive] = useState(true);
  const [expanded, setExpanded] = useState<number | null>(null);
  const filter = {
    q: params.get('q') ?? '',
    client: params.get('client') ?? '',
    type: params.get('type') ?? '',
    status: params.get('status') ?? '',
    node: params.get('node') ?? '',
  };
  const qs = new URLSearchParams({ ...filter, limit: '300' }).toString();
  const { data, error, reload } = useLoad(() => api.get<{ entries: LogEntry[] }>(`/api/querylog?${qs}`), [qs, live], live ? 3000 : undefined);
  const set = (k: keyof typeof filter, v: string) => {
    const p = new URLSearchParams(params);
    if (v) p.set(k, v);
    else p.delete(k);
    setParams(p, { replace: true });
  };
  const nodes = [...new Set(data?.entries.map((e) => e.node))];

  return (
    <div className='mx-auto flex w-full max-w-[1240px] flex-col gap-5'>
      <PageHead
        title='Query log'
        sub='Recent queries from all nodes, newest first. Click a row to see why it was answered the way it was.'
        actions={
          <>
            <span className='inline-flex items-center gap-1.5 text-small text-muted'>
              <span className={`dot ${live ? 'ok' : 'off'}`} />
              {live ? 'Updating every 3 seconds' : 'Paused'}
            </span>
            <button className='btn' onClick={() => setLive(!live)}>
              {live ? (
                <>
                  <Pause /> Pause
                </>
              ) : (
                <>
                  <Play /> Resume
                </>
              )}
            </button>
          </>
        }
      />
      <div className='rounded-lg border border-line bg-surface shadow-card'>
        <div className='flex flex-wrap items-center justify-between gap-3 border-b border-line-soft px-5 py-4'>
          <div className='flex flex-wrap items-center gap-2.5 flex-1'>
            <div className='relative [&>svg]:absolute [&>svg]:top-[9px] [&>svg]:left-2.5 [&>svg]:size-4 [&>svg]:text-faint [&_.input]:pl-8 flex-[1_1_240px]'>
              <Search />
              <input className='input' placeholder='Domain, client or answer' aria-label='Search' value={filter.q} onChange={(e) => set('q', e.target.value)} />
            </div>
            <input className='input w-[150px]' placeholder='Client IP' aria-label='Client IP' value={filter.client} onChange={(e) => set('client', e.target.value)} />
            <select className='input w-[110px]' value={filter.type} onChange={(e) => set('type', e.target.value)} aria-label='Record type'>
              <option value=''>All types</option>
              {['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'SRV', 'PTR', 'HTTPS', 'SOA', 'NS'].map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
            <select className='input w-[140px]' value={filter.status} onChange={(e) => set('status', e.target.value)} aria-label='Result'>
              <option value=''>All results</option>
              {Object.keys(STATUS_BADGE).map((s) => (
                <option key={s} value={s}>
                  {sentence(s)}
                </option>
              ))}
            </select>
            <select className='input w-[140px]' value={filter.node} onChange={(e) => set('node', e.target.value)} aria-label='Node'>
              <option value=''>All nodes</option>
              {[...new Set([...nodes, filter.node].filter(Boolean))].map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </div>
        </div>
        {!data ? (
          <LoadState error={error} retry={reload} what='the query log' />
        ) : data.entries.length === 0 ? (
          <Empty icon={<Activity />} title='No queries match' />
        ) : (
          <div className='overflow-x-auto'>
            <table className='tbl'>
              <thead>
                <tr>
                  <th className='w-[90px]'>Time</th>
                  <th>Domain</th>
                  <th className='w-[70px]'>Type</th>
                  <th className='w-[120px]'>Client</th>
                  <th className='w-[105px]'>Result</th>
                  <th>Answer</th>
                  <th className='w-[90px]'>Node</th>
                  <th className='text-right tabular-nums w-[80px]'>Duration</th>
                </tr>
              </thead>
              <tbody>
                {data.entries.map((e, i) => (
                  <Fragment key={i}>
                    <tr className='hover:bg-[#fafbfc] cursor-pointer' onClick={() => setExpanded(expanded === i ? null : i)}>
                      <td className='text-faint text-small'>{new Date(e.time).toLocaleTimeString()}</td>
                      <td className='truncate max-w-[300px]' title={e.name}>
                        {e.name}
                      </td>
                      <td>
                        <span className='badge type'>{e.type}</span>
                      </td>
                      <td className='font-mono text-small'>{e.client}</td>
                      <td>
                        <span className={`badge ${STATUS_BADGE[e.status] ?? ''}`}>{sentence(e.status)}</span>
                      </td>
                      <td className='font-mono text-small truncate max-w-[280px]' title={e.answer}>
                        {e.answer || <span className='text-faint'>{e.rcode}</span>}
                      </td>
                      <td className='text-small text-muted'>{e.node}</td>
                      <td className='text-right tabular-nums text-small text-faint'>{e.duration_us < 1000 ? `${e.duration_us} µs` : `${(e.duration_us / 1000).toFixed(1)} ms`}</td>
                    </tr>
                    {expanded === i && (
                      <tr>
                        <td className='bg-surface-2' colSpan={8}>
                          <div className='flex flex-col gap-2.5 text-small'>
                            <div>
                              <b>Response code:</b> {e.rcode}
                              {e.upstream && (
                                <>
                                  {' '}
                                  · <b>Answered by:</b> {e.upstream}
                                </>
                              )}
                            </div>
                            {e.reason && (
                              <div>
                                <b>Reason:</b> {e.reason}
                              </div>
                            )}
                            {e.answer && <div className='font-mono text-small'>{e.answer}</div>}
                            <div>
                              <Link to={`/lookup?name=${encodeURIComponent(e.name)}&type=${e.type}&client=${encodeURIComponent(e.client)}`}>Trace this lookup</Link>
                              {e.status === 'blocked' && (
                                <>
                                  {' '}
                                  · <Link to='/rules'>Add an allow rule</Link>
                                </>
                              )}
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
