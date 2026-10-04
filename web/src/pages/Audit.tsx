import { Fragment, useState } from 'react';
import { FileClock, Search } from 'lucide-react';
import { api, type AuditEntry } from '../api';
import { Empty, LoadState, PageHead, sentence, useLoad } from '../components/ui';

const ACTION_BADGE: Record<string, string> = { create: 'ok', update: 'info', delete: 'danger', restore: 'warn', import: 'info' };

// top level only, good enough for audit view
function diff(before: unknown, after: unknown): [string, string, string][] {
  const b = (before ?? {}) as Record<string, unknown>;
  const a = (after ?? {}) as Record<string, unknown>;
  const keys = [...new Set([...Object.keys(b), ...Object.keys(a)])].filter((k) => !['updated_at', 'created_at', 'serial'].includes(k));
  const show = (v: unknown) => (v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v));
  return keys.filter((k) => JSON.stringify(b[k]) !== JSON.stringify(a[k])).map((k) => [k, show(b[k]), show(a[k])]);
}

export default function Audit() {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<number | null>(null);
  const { data, error, reload } = useLoad(() => api.get<AuditEntry[]>(`/api/audit?limit=500&object=${encodeURIComponent(q)}`), [q]);
  return (
    <div className='mx-auto flex w-full max-w-[1240px] flex-col gap-5'>
      <PageHead title='Audit log' sub='Every configuration change with user, time, object and the values before and after. Click an entry for details.' />
      <div className='rounded-lg border border-line bg-surface shadow-card'>
        <div className='flex flex-wrap items-center justify-between gap-3 border-b border-line-soft px-5 py-4'>
          <div className='relative w-[320px] max-w-full [&_.input]:pl-8 [&>svg]:absolute [&>svg]:top-[9px] [&>svg]:left-2.5 [&>svg]:size-4 [&>svg]:text-faint'>
            <Search />
            <input className='input' placeholder='Filter by object type or name' aria-label='Filter by object type or name' value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
        </div>
        {!data ? (
          <LoadState error={error} retry={reload} what='the audit log' />
        ) : data.length === 0 ? (
          <Empty icon={<FileClock />} title='No changes recorded' />
        ) : (
          <div className='overflow-x-auto'>
            <table className='tbl'>
              <thead>
                <tr>
                  <th className='w-[180px]'>Time</th>
                  <th>User</th>
                  <th>Action</th>
                  <th>Object</th>
                  <th>Name</th>
                </tr>
              </thead>
              <tbody>
                {data.map((e, i) => (
                  <Fragment key={i}>
                    <tr className='hover:bg-[#fafbfc] cursor-pointer' onClick={() => setOpen(open === i ? null : i)}>
                      <td className='text-small text-muted'>{new Date(e.time).toLocaleString()}</td>
                      <td>{e.user}</td>
                      <td>
                        <span className={`badge ${ACTION_BADGE[e.action] ?? ''}`}>{sentence(e.action)}</span>
                      </td>
                      <td>{e.object}</td>
                      <td className='font-mono text-small'>{e.name}</td>
                    </tr>
                    {open === i && (
                      <tr>
                        <td className='bg-surface-2' colSpan={5}>
                          {e.before || e.after ? (
                            <table className='tbl bg-surface'>
                              <thead>
                                <tr>
                                  <th>Field</th>
                                  <th>Before</th>
                                  <th>After</th>
                                </tr>
                              </thead>
                              <tbody>
                                {diff(e.before, e.after).map(([k, b, a]) => (
                                  <tr key={k}>
                                    <td>
                                      <b>{k}</b>
                                    </td>
                                    <td className='font-mono text-small break-all max-w-[460px] text-danger'>{b}</td>
                                    <td className='font-mono text-small break-all max-w-[460px] text-ok'>{a}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          ) : (
                            <span className='text-muted text-small'>No field details for this action.</span>
                          )}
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
