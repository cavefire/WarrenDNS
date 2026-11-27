import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Badge, Button, Input, Select, Table } from '@cloudflare/kumo';
import { MagnifyingGlassIcon } from '@phosphor-icons/react';
import { api, type LookupResult } from '../api';
import { Card, FormError, Page, TypeBadge, errMsg, sentence } from '../components/ui';

type BadgeVariant = 'error' | 'info' | 'success' | 'outline' | 'secondary' | 'warning';

const STATUS: Record<string, [BadgeVariant, string]> = {
  local: ['info', 'Answered from a local zone'],
  blocked: ['error', 'Blocked'],
  cached: ['success', 'Answered from cache'],
  forwarded: ['outline', 'Answered by a conditional forwarder'],
  upstream: ['secondary', 'Answered by an upstream resolver'],
  refused: ['warning', 'Refused'],
  error: ['warning', 'Failed'],
};

const TYPES = ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'SRV', 'NS', 'PTR', 'SOA', 'CAA', 'HTTPS'];

export default function Lookup() {
  const [params] = useSearchParams();
  const [name, setName] = useState(params.get('name') ?? '');
  const [type, setType] = useState(params.get('type') ?? 'A');
  const [client, setClient] = useState(params.get('client') ?? '');
  const [res, setRes] = useState<LookupResult | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const run = async () => {
    if (!name.trim()) return;
    setBusy(true);
    setError('');
    try {
      setRes(await api.post<LookupResult>('/api/lookup', { name, type, client }));
    } catch (e) {
      setError(errMsg(e));
      setRes(null);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (params.get('name')) run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [badge, label] = res ? (STATUS[res.status] ?? (['secondary', res.status] as const)) : (['secondary', ''] as const);
  const records = res ? [...res.answers.map((r) => ['Answer', r] as const), ...res.authority.map((r) => ['Authority', r] as const)] : [];
  return (
    <Page
      title='Lookup tool'
      sub='Resolve a name the way a given client would, and see every step: access control, local zones, client policy, blocking, forwarders, cache and upstreams.'
      docs='guides/query-log-and-lookup'
    >
      <Card title='Look up a name'>
        <form
          className='grid grid-cols-[minmax(220px,2fr)_130px_minmax(160px,1fr)_auto] items-end gap-3 max-md:grid-cols-1'
          onSubmit={(e) => {
            e.preventDefault();
            run();
          }}
        >
          <Input label='Name' autoFocus placeholder='nas.home.lan or ads.example.com' value={name} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setName(e.target.value)} />
          <Select label='Type' className='w-full' value={type} onValueChange={(v: string | null) => v && setType(v)} items={TYPES.map((t) => ({ value: t, label: t }))} />
          <Input label='As client' required={false} placeholder='127.0.0.1' value={client} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setClient(e.target.value)} />
          <Button type='submit' variant='primary' icon={<MagnifyingGlassIcon />} disabled={!name.trim()} loading={busy}>
            Look up
          </Button>
        </form>
      </Card>
      <FormError>{error}</FormError>
      {res && (
        <>
          <Card
            title={
              <span className='flex flex-wrap items-center gap-2.5 text-kumo-default'>
                <Badge variant={badge}>{sentence(res.status)}</Badge>
                {label}
              </span>
            }
            actions={
              <span className='text-sm text-kumo-subtle'>
                {res.rcode}
                {res.authoritative && ' · Authoritative'}
                {res.authentic_data && ' · DNSSEC validated'}
              </span>
            }
            flush
          >
            <ol>
              {res.steps.map((s, i) => (
                <li key={i} className='grid grid-cols-[120px_1fr] items-baseline gap-3.5 border-b border-kumo-fill px-4 py-2.5 last:border-b-0 max-sm:grid-cols-1 max-sm:gap-1'>
                  <span className='text-sm font-medium text-kumo-subtle'>{s.stage === 'acl' ? 'Access control' : sentence(s.stage)}</span>
                  <span className='min-w-0 wrap-break-word'>{s.detail}</span>
                </li>
              ))}
            </ol>
          </Card>
          <Card title='Answer' flush>
            {records.length === 0 ? (
              <div className='px-4 py-3 text-kumo-subtle'>No records ({res.rcode}).</div>
            ) : (
              <div className='overflow-x-auto'>
                <Table>
                  <Table.Header>
                    <Table.Row>
                      <Table.Head className='w-28'>Section</Table.Head>
                      <Table.Head>Name</Table.Head>
                      <Table.Head className='w-24'>Type</Table.Head>
                      <Table.Head className='w-24 text-right'>TTL</Table.Head>
                      <Table.Head>Data</Table.Head>
                    </Table.Row>
                  </Table.Header>
                  <Table.Body>
                    {records.map(([sec, r], i) => (
                      <Table.Row key={i}>
                        <Table.Cell className='text-kumo-subtle'>{sec}</Table.Cell>
                        <Table.Cell className='font-mono text-sm'>{r.name}</Table.Cell>
                        <Table.Cell>
                          <TypeBadge type={r.type} />
                        </Table.Cell>
                        <Table.Cell className='text-right tabular-nums'>{r.ttl}</Table.Cell>
                        <Table.Cell className='max-w-115 font-mono text-sm wrap-anywhere'>{r.data}</Table.Cell>
                      </Table.Row>
                    ))}
                  </Table.Body>
                </Table>
              </div>
            )}
          </Card>
        </>
      )}
    </Page>
  );
}
