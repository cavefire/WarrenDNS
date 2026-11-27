import { Fragment, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Badge, Button, Input, Select, Table } from '@cloudflare/kumo';
import { ArrowLineUpIcon, CaretRightIcon, PauseIcon, PlayIcon, PulseIcon } from '@phosphor-icons/react';
import { api, type LogEntry } from '../api';
import { Empty, ListToolbar, NoMatches, LoadState, Page, Pager, TableBox, TypeBadge, sentence, useLoad } from '../components/ui';

type BadgeVariant = 'error' | 'info' | 'success' | 'outline' | 'secondary' | 'warning';

const STATUS_BADGE: Record<string, BadgeVariant> = {
  blocked: 'error',
  local: 'info',
  cached: 'success',
  forwarded: 'outline',
  upstream: 'secondary',
  refused: 'warning',
  error: 'warning',
};

const SIZES = [25, 50, 100];
const SIZE = 50;

const TYPES = ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'SRV', 'PTR', 'HTTPS', 'SOA', 'NS'];

function StatusBadge({ status }: { status: string }) {
  return <Badge variant={STATUS_BADGE[status] ?? 'secondary'}>{sentence(status)}</Badge>;
}

const duration = (us: number) => (us < 1000 ? `${us} µs` : `${(us / 1000).toFixed(1)} ms`);
const clock = (t: string) => new Date(t).toLocaleTimeString();

// no ids in the log, so time+node+client+name+type and a counter for repeats
function withKeys(entries: LogEntry[]): [string, LogEntry][] {
  const seen = new Map<string, number>();
  return entries.map((e) => {
    const base = [e.time, e.node, e.client, e.name, e.type].join('|');
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return [n ? `${base}|${n}` : base, e];
  });
}

const detailsLabel = (e: LogEntry) => `Show details of the ${e.type} query for ${e.name} from ${e.client} at ${clock(e.time)}`;

function Details({ e }: { e: LogEntry }) {
  return (
    <div className='flex flex-col gap-2 text-sm'>
      <div className='wrap-anywhere'>
        <span className='text-kumo-subtle'>Domain:</span> {e.name}
      </div>
      <div>
        <span className='text-kumo-subtle'>Response code:</span> {e.rcode}
        {e.upstream && (
          <>
            {' '}
            · <span className='text-kumo-subtle'>Answered by:</span> {e.upstream}
          </>
        )}
      </div>
      {e.reason && (
        <div>
          <span className='text-kumo-subtle'>Reason:</span> {e.reason}
        </div>
      )}
      {e.answer && <div className='font-mono wrap-anywhere'>{e.answer}</div>}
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
  );
}

export default function QueryLog() {
  const [params, setParams] = useSearchParams();
  const [live, setLive] = useState(true);
  const [expanded, setExpanded] = useState<string | null>(null);
  const filter = {
    q: params.get('q') ?? '',
    client: params.get('client') ?? '',
    type: params.get('type') ?? '',
    status: params.get('status') ?? '',
    node: params.get('node') ?? '',
  };
  const page = Math.max(1, Math.floor(Number(params.get('page'))) || 1);
  const size = SIZES.includes(Number(params.get('size'))) ? Number(params.get('size')) : SIZE;
  // Older pages pinned to the newest entry seen, otherwise new queries shift them
  const before = page > 1 ? (params.get('before') ?? '') : '';
  const updating = live && page === 1;
  const query = { ...filter, before, limit: String(size + 1), offset: String((page - 1) * size) };
  const qs = new URLSearchParams(Object.entries(query).filter(([, v]) => v)).toString();
  const { data, error, reload } = useLoad(() => api.get<{ entries: LogEntry[] }>(`/api/querylog?${qs}`), [qs, updating], updating ? 3000 : undefined);
  const firstPage = (p: URLSearchParams) => {
    p.delete('page');
    p.delete('before');
  };
  // functional update or a debounced text write undoes a select change
  const set = (k: keyof typeof filter, v: string) =>
    setParams(
      (prev) => {
        const p = new URLSearchParams(prev);
        if ((prev.get(k) ?? '') !== (v === 'all' ? '' : v)) firstPage(p);
        if (v && v !== 'all') p.set(k, v);
        else p.delete(k);
        return p;
      },
      { replace: true }
    );
  const goto = (n: number) => {
    // `before` is exclusive, +1ms keeps that entry
    const newest = page === 1 && data?.entries[0] ? new Date(Date.parse(data.entries[0].time) + 1).toISOString() : before;
    setParams((prev) => {
      const p = new URLSearchParams(prev);
      if (n <= 1) firstPage(p);
      else {
        p.set('page', String(n));
        if (newest) p.set('before', newest);
      }
      return p;
    });
    if (n <= 1) setLive(true);
    setExpanded(null);
  };
  const resize = (n: number) =>
    setParams(
      (prev) => {
        const p = new URLSearchParams(prev);
        firstPage(p);
        if (n === SIZE) p.delete('size');
        else p.set('size', String(n));
        return p;
      },
      { replace: true }
    );
  // writing every keystroke to the URL races the router and drops chars
  const [text, setText] = useState({ q: filter.q, client: filter.client });
  const written = useRef({ q: filter.q, client: filter.client });
  useEffect(() => {
    if (filter.q !== written.current.q || filter.client !== written.current.client) {
      written.current = { q: filter.q, client: filter.client };
      setText({ q: filter.q, client: filter.client });
    }
  }, [filter.q, filter.client]);
  useEffect(() => {
    const t = setTimeout(() => {
      const q = text.q.trim();
      const client = text.client.trim();
      if (q === written.current.q && client === written.current.client) return;
      written.current = { q, client };
      setParams(
        (prev) => {
          const p = new URLSearchParams(prev);
          firstPage(p);
          for (const [k, v] of [
            ['q', q],
            ['client', client],
          ])
            if (v) p.set(k, v);
            else p.delete(k);
          return p;
        },
        { replace: true }
      );
    }, 300);
    return () => clearTimeout(t);
  }, [text, setParams]);
  const nodes = [...new Set([...(data?.entries.map((e) => e.node) ?? []), filter.node].filter(Boolean))];
  const toggle = (key: string) => setExpanded(expanded === key ? null : key);
  const filtered = Object.values(filter).some(Boolean);
  const entries = data?.entries.slice(0, size) ?? [];
  const rows = withKeys(entries);
  const hasNext = (data?.entries.length ?? 0) > size;

  return (
    <Page title='Query log' sub="Recent queries from all nodes, newest first. Open a query's details to see why it was answered the way it was." docs='guides/query-log-and-lookup'>
      <ListToolbar
        search={{ value: text.q, onChange: (q) => setText((t) => ({ ...t, q })), placeholder: 'Domain, client or answer' }}
        filters={
          <>
            <Input
              className='w-32 max-sm:flex-1'
              placeholder='Client IP'
              aria-label='Client IP'
              value={text.client}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
                const client = e.target.value;
                setText((t) => ({ ...t, client }));
              }}
            />
            <Select
              aria-label='Record type'
              className='w-32 max-sm:flex-1'
              value={filter.type || 'all'}
              onValueChange={(v: string | null) => set('type', v ?? '')}
              items={[{ value: 'all', label: 'All types' }, ...TYPES.map((t) => ({ value: t, label: t }))]}
            />
            <Select
              aria-label='Result'
              className='w-32 max-sm:flex-1'
              value={filter.status || 'all'}
              onValueChange={(v: string | null) => set('status', v ?? '')}
              items={[{ value: 'all', label: 'All results' }, ...Object.keys(STATUS_BADGE).map((s) => ({ value: s, label: sentence(s) }))]}
            />
            <Select
              aria-label='Node'
              className='w-32 max-sm:flex-1'
              value={filter.node || 'all'}
              onValueChange={(v: string | null) => set('node', v ?? '')}
              items={[{ value: 'all', label: 'All nodes' }, ...nodes.map((n) => ({ value: n, label: n }))]}
            />
          </>
        }
        actions={
          <>
            <Badge variant={updating ? 'success' : 'neutral'} appearance='dot' className='h-9 gap-2 rounded-lg px-3 text-sm font-normal ring-kumo-line'>
              {updating ? 'Updating every 3 seconds' : page > 1 ? 'Paused while you browse older pages' : 'Paused'}
            </Badge>
            {page > 1 ? (
              <Button icon={<ArrowLineUpIcon />} onClick={() => goto(1)}>
                Back to newest
              </Button>
            ) : (
              <Button icon={live ? <PauseIcon /> : <PlayIcon />} onClick={() => setLive(!live)}>
                {live ? 'Pause' : 'Resume'}
              </Button>
            )}
          </>
        }
      >
        <TableBox>
          {!data ? (
            <LoadState error={error} retry={reload} what='the query log' />
          ) : entries.length === 0 && page === 1 ? (
            filtered ? (
              <NoMatches>{filter.q ? 'No queries match your search.' : 'No queries match the filter.'}</NoMatches>
            ) : (
              <Empty icon={<PulseIcon />} title='No queries yet'>
                Queries show up here as soon as clients use one of the nodes.
              </Empty>
            )
          ) : (
            <>
              <div className='flex flex-col md:hidden'>
                {rows.map(([key, e]) => (
                  <div key={key} className='border-b border-kumo-fill last:border-b-0'>
                    <button
                      type='button'
                      className='flex w-full flex-col gap-1.5 px-4 py-3 text-left hover:bg-kumo-overlay focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-kumo-brand'
                      aria-expanded={expanded === key}
                      onClick={() => toggle(key)}
                    >
                      <span className='flex items-center justify-between gap-3'>
                        <span className='min-w-0 font-medium wrap-anywhere'>{e.name}</span>
                        <StatusBadge status={e.status} />
                      </span>
                      <span className='flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-kumo-subtle'>
                        <TypeBadge type={e.type} />
                        <span className='font-mono'>{e.client}</span>·<span>{clock(e.time)}</span>·<span className='tabular-nums'>{duration(e.duration_us)}</span>
                      </span>
                    </button>
                    {expanded === key && (
                      <div className='bg-kumo-elevated px-4 py-3'>
                        <Details e={e} />
                      </div>
                    )}
                  </div>
                ))}
              </div>
              <div className='overflow-x-auto max-md:hidden'>
                <Table className='[&_td]:py-2'>
                  <Table.Header>
                    <Table.Row>
                      <Table.Head className='w-10'>
                        <span className='sr-only'>Details</span>
                      </Table.Head>
                      <Table.Head className='w-24'>Time</Table.Head>
                      <Table.Head>Domain</Table.Head>
                      <Table.Head className='w-20'>Type</Table.Head>
                      <Table.Head className='w-32'>Client</Table.Head>
                      <Table.Head className='w-28'>Result</Table.Head>
                      <Table.Head>Answer</Table.Head>
                      <Table.Head className='w-24'>Node</Table.Head>
                      <Table.Head className='w-24 text-right'>Duration</Table.Head>
                    </Table.Row>
                  </Table.Header>
                  <Table.Body>
                    {rows.map(([key, e]) => (
                      <Fragment key={key}>
                        <Table.Row variant={expanded === key ? 'selected' : 'default'}>
                          <Table.Cell className='pr-0'>
                            <Button
                              variant='ghost'
                              size='sm'
                              shape='square'
                              aria-label={detailsLabel(e)}
                              aria-expanded={expanded === key}
                              icon={<CaretRightIcon className={`transition-transform ${expanded === key ? 'rotate-90' : ''}`} />}
                              onClick={() => toggle(key)}
                            />
                          </Table.Cell>
                          <Table.Cell className='text-sm whitespace-nowrap text-kumo-subtle tabular-nums'>{clock(e.time)}</Table.Cell>
                          <Table.Cell className='max-w-75 wrap-anywhere'>{e.name}</Table.Cell>
                          <Table.Cell>
                            <TypeBadge type={e.type} />
                          </Table.Cell>
                          <Table.Cell className='font-mono text-sm'>{e.client}</Table.Cell>
                          <Table.Cell>
                            <StatusBadge status={e.status} />
                          </Table.Cell>
                          <Table.Cell className={`max-w-70 truncate text-sm ${e.answer ? 'font-mono' : ''}`} title={e.answer}>
                            {e.answer || <span className='text-kumo-subtle'>{e.rcode}</span>}
                          </Table.Cell>
                          <Table.Cell className='text-sm text-kumo-subtle'>{e.node}</Table.Cell>
                          <Table.Cell className='text-right text-sm whitespace-nowrap text-kumo-subtle tabular-nums'>{duration(e.duration_us)}</Table.Cell>
                        </Table.Row>
                        {expanded === key && (
                          <Table.Row>
                            <Table.Cell className='bg-kumo-elevated' colSpan={9}>
                              <Details e={e} />
                            </Table.Cell>
                          </Table.Row>
                        )}
                      </Fragment>
                    ))}
                  </Table.Body>
                </Table>
              </div>
              <Pager page={page} size={size} sizes={SIZES} hasNext={hasNext} count={entries.length} onPage={goto} onSize={resize} />
            </>
          )}
        </TableBox>
      </ListToolbar>
    </Page>
  );
}
