import { Fragment, useEffect, useMemo, useState } from 'react';
import { Badge, Button, Table } from '@cloudflare/kumo';
import { CaretRightIcon, ClockCounterClockwiseIcon } from '@phosphor-icons/react';
import { api, type AuditEntry } from '../api';
import { Dash, Empty, ListToolbar, NoMatches, LoadState, Page, Pager, TableBox, sentence, useLoad } from '../components/ui';

type BadgeVariant = 'success' | 'info' | 'error' | 'warning' | 'secondary';
const ACTION_BADGE: Record<string, BadgeVariant> = { create: 'success', update: 'info', delete: 'error', restore: 'warning', import: 'info' };

// top level only, good enough for audit view
function diff(before: unknown, after: unknown): [string, string, string][] {
  const b = (before ?? {}) as Record<string, unknown>;
  const a = (after ?? {}) as Record<string, unknown>;
  const keys = [...new Set([...Object.keys(b), ...Object.keys(a)])].filter((k) => !['updated_at', 'created_at', 'serial'].includes(k));
  const show = (v: unknown) => (v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v));
  return keys.filter((k) => JSON.stringify(b[k]) !== JSON.stringify(a[k])).map((k) => [k, show(b[k]), show(a[k])]);
}

function ActionBadge({ action }: { action: string }) {
  return <Badge variant={ACTION_BADGE[action] ?? 'secondary'}>{sentence(action)}</Badge>;
}

const value = (v: string) => v || <Dash />;

function Details({ e, stacked }: { e: AuditEntry; stacked?: boolean }) {
  if (!e.before && !e.after) return <p className='text-sm text-kumo-subtle'>No field details for this action.</p>;
  const rows = diff(e.before, e.after);
  if (!rows.length) return <p className='text-sm text-kumo-subtle'>No field details for this action.</p>;
  if (stacked)
    return (
      <dl className='flex flex-col gap-3'>
        {rows.map(([k, b, a]) => (
          <div key={k} className='flex flex-col gap-1'>
            <dt className='font-medium'>{k}</dt>
            <dd className='font-mono text-sm wrap-anywhere text-kumo-danger'>− {value(b)}</dd>
            <dd className='font-mono text-sm wrap-anywhere text-kumo-success'>+ {value(a)}</dd>
          </div>
        ))}
      </dl>
    );
  return (
    <div className='overflow-x-auto rounded-lg bg-kumo-base ring ring-kumo-line'>
      <Table>
        <Table.Header>
          <Table.Row>
            <Table.Head className='w-48'>Field</Table.Head>
            <Table.Head>Before</Table.Head>
            <Table.Head>After</Table.Head>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {rows.map(([k, b, a]) => (
            <Table.Row key={k}>
              <Table.Cell className='font-medium'>{k}</Table.Cell>
              <Table.Cell className='max-w-115 font-mono text-sm wrap-anywhere text-kumo-danger'>{value(b)}</Table.Cell>
              <Table.Cell className='max-w-115 font-mono text-sm wrap-anywhere text-kumo-success'>{value(a)}</Table.Cell>
            </Table.Row>
          ))}
        </Table.Body>
      </Table>
    </div>
  );
}

const baseLabel = (e: AuditEntry) => `Show details of the ${e.action} of ${[e.object, e.name].filter(Boolean).join(' ') || 'an object'}${e.user ? ` by ${e.user}` : ''} at ${new Date(e.time).toLocaleString()}`;

function detailsLabels(entries: AuditEntry[]): string[] {
  const base = entries.map(baseLabel);
  const total = new Map<string, number>();
  for (const l of base) total.set(l, (total.get(l) ?? 0) + 1);
  const seen = new Map<string, number>();
  return base.map((l) => {
    const n = total.get(l)!;
    if (n === 1) return l;
    const k = (seen.get(l) ?? 0) + 1;
    seen.set(l, k);
    return `${l}, ${k} of ${n}`;
  });
}

// types the server writes (src/api.rs, src/auth.rs), more get added from loaded entries
const OBJECT_TYPES = new Set([
  'backup',
  'blocking',
  'blocklist',
  'certificate',
  'certificate-names',
  'client rule',
  'forwarder',
  'group',
  'letsencrypt',
  'listeners',
  'node',
  'record',
  'rule',
  'settings',
  'single sign-on',
  'token',
  'upstream',
  'user',
  'web-certificate',
  'zone',
]);

const entryKey = (e: AuditEntry) => JSON.stringify([e.time, e.user, e.action, e.object, e.name, e.before, e.after]);

// server matches type exactly but name by substring, so a partial type
// fetches every matching type and merges here (pages are <= 100, fine)
async function loadAudit(search: string, page: number, size: number): Promise<{ rows: AuditEntry[]; hasNext: boolean }> {
  const offset = (page - 1) * size;
  const get = (object: string, limit: number, offset: number) => api.get<AuditEntry[]>(`/api/audit?limit=${limit}&offset=${offset}&object=${encodeURIComponent(object)}`);
  const s = search.toLowerCase();
  const types = s ? [...OBJECT_TYPES].filter((t) => t !== search && t.includes(s)) : [];
  if (!types.length) {
    const l = await get(search, size + 1, offset);
    for (const e of l) if (e.object) OBJECT_TYPES.add(e.object);
    return { rows: l.slice(0, size), hasNext: l.length > size };
  }
  const lists = await Promise.all([search, ...types].map((t) => get(t, offset + size + 1, 0)));
  for (const l of lists) for (const e of l) if (e.object) OBJECT_TYPES.add(e.object);
  const all = new Map<string, AuditEntry>();
  for (const l of lists) for (const e of l) all.set(entryKey(e), e);
  const merged = [...all.values()].sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
  return { rows: merged.slice(offset, offset + size), hasNext: merged.length > offset + size };
}

export default function Audit() {
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(50);
  useEffect(() => {
    const t = setTimeout(() => {
      const s = q.trim();
      if (s === search) return;
      setSearch(s);
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [q, search]);
  const [open, setOpen] = useState<number | null>(null);
  const { data: result, error, reload } = useLoad(() => loadAudit(search, page, size), [search, page, size]);
  const data = result?.rows;
  const labels = useMemo(() => detailsLabels(data ?? []), [data]);
  useEffect(() => setOpen(null), [search, page, size]);
  const toggle = (i: number) => setOpen(open === i ? null : i);
  return (
    <Page title='Audit log' sub='Every configuration change with user, time, object and the values before and after. Open an entry for its details.' docs='users-and-access'>
      <ListToolbar search={{ value: q, onChange: setQ, placeholder: 'Filter by object type or name' }}>
        <TableBox>
          {!data ? (
            <LoadState error={error} retry={reload} what='the audit log' />
          ) : data.length === 0 && page === 1 ? (
            search ? (
              <NoMatches>No changes match your search.</NoMatches>
            ) : (
              <Empty icon={<ClockCounterClockwiseIcon />} title='No changes yet'>
                Every change to zones, records, rules and settings shows up here.
              </Empty>
            )
          ) : (
            <>
              <div className='flex flex-col gap-2 p-2 md:hidden'>
                {data.map((e, i) => (
                  <article key={i} className='overflow-hidden rounded-lg bg-kumo-base ring ring-kumo-line'>
                    <button
                      type='button'
                      className='flex w-full cursor-pointer flex-col gap-1.5 p-3 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-kumo-brand'
                      aria-label={labels[i]}
                      aria-expanded={open === i}
                      onClick={() => toggle(i)}
                    >
                      <span className='flex items-center gap-2'>
                        <ActionBadge action={e.action} />
                        <span className='min-w-0 flex-1 truncate'>{e.object}</span>
                        <CaretRightIcon size={14} className={`flex-none text-kumo-subtle transition-transform ${open === i ? 'rotate-90' : ''}`} />
                      </span>
                      <span className='wrap-anywhere'>{e.name || <Dash />}</span>
                      <span className='text-sm text-kumo-subtle'>
                        {e.user} · {new Date(e.time).toLocaleString()}
                      </span>
                    </button>
                    {open === i && (
                      <div className='border-t border-kumo-fill bg-kumo-elevated p-3'>
                        <Details e={e} stacked />
                      </div>
                    )}
                  </article>
                ))}
              </div>
              <div className='overflow-x-auto max-md:hidden'>
                <Table>
                  <Table.Header>
                    <Table.Row>
                      <Table.Head className='w-10'>
                        <span className='sr-only'>Details</span>
                      </Table.Head>
                      <Table.Head className='w-52'>Time</Table.Head>
                      <Table.Head>User</Table.Head>
                      <Table.Head>Action</Table.Head>
                      <Table.Head>Object</Table.Head>
                      <Table.Head>Name</Table.Head>
                    </Table.Row>
                  </Table.Header>
                  <Table.Body>
                    {data.map((e, i) => (
                      <Fragment key={i}>
                        <Table.Row variant={open === i ? 'selected' : 'default'}>
                          <Table.Cell className='pr-0'>
                            <Button
                              variant='ghost'
                              size='sm'
                              shape='square'
                              aria-label={labels[i]}
                              aria-expanded={open === i}
                              icon={<CaretRightIcon className={`transition-transform ${open === i ? 'rotate-90' : ''}`} />}
                              onClick={() => toggle(i)}
                            />
                          </Table.Cell>
                          <Table.Cell className='whitespace-nowrap text-kumo-subtle'>{new Date(e.time).toLocaleString()}</Table.Cell>
                          <Table.Cell>{e.user || <Dash />}</Table.Cell>
                          <Table.Cell>
                            <ActionBadge action={e.action} />
                          </Table.Cell>
                          <Table.Cell>{e.object || <Dash />}</Table.Cell>
                          <Table.Cell className='max-w-80 wrap-anywhere'>{e.name || <Dash />}</Table.Cell>
                        </Table.Row>
                        {open === i && (
                          <Table.Row>
                            <Table.Cell colSpan={6} className='bg-kumo-elevated p-4'>
                              <Details e={e} />
                            </Table.Cell>
                          </Table.Row>
                        )}
                      </Fragment>
                    ))}
                  </Table.Body>
                </Table>
              </div>
              <Pager
                page={page}
                size={size}
                hasNext={result.hasNext}
                count={data.length}
                onPage={setPage}
                onSize={(n) => {
                  setSize(n);
                  setPage(1);
                }}
              />
            </>
          )}
        </TableBox>
      </ListToolbar>
    </Page>
  );
}
