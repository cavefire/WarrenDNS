import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Badge, Button, Input, Select, Table, Tabs } from '@cloudflare/kumo';
import { ArrowCounterClockwiseIcon, CaretRightIcon, GlobeHemisphereWestIcon, PlusIcon } from '@phosphor-icons/react';
import { api, timeAgo, zoneLevel, type Zone, type ZoneMode, type ZoneSummary } from '../api';
import { Empty, ListToolbar, LoadState, Modal, Page, TableBox, errMsg, useCan, useLoad, useSession, useToast, ZoneLevelBadge, BoxStrip, NoMatches } from '../components/ui';

// 192.168.1.0/24 -> 1.168.192.in-addr.arpa
export function reverseZoneFor(cidr: string): string | null {
  const [ip, lenStr] = cidr.trim().split('/');
  const len = Number(lenStr);
  if (/^\d+\.\d+\.\d+\.\d+$/.test(ip ?? '')) {
    if (![8, 16, 24].includes(len)) return null;
    const octets = ip.split('.').slice(0, len / 8);
    if (octets.some((o) => Number(o) > 255)) return null;
    return `${octets.reverse().join('.')}.in-addr.arpa`;
  }
  if (ip?.includes(':') && len % 4 === 0 && len > 0 && len <= 124) {
    const parts = ip.split('::');
    const head = parts[0] ? parts[0].split(':') : [];
    const tail = parts[1] ? parts[1].split(':') : [];
    const groups = [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail].map((g) => g.padStart(4, '0'));
    const nibbles = groups
      .join('')
      .slice(0, len / 4)
      .split('');
    return `${nibbles.reverse().join('.')}.ip6.arpa`;
  }
  return null;
}

export function ModeField({ mode, onChange, disabled }: { mode: ZoneMode; onChange: (m: ZoneMode) => void; disabled?: boolean }) {
  return (
    <Select
      label='Mode'
      className='w-full'
      disabled={disabled}
      value={mode}
      onValueChange={(v: string | null) => v && onChange(v as ZoneMode)}
      items={{ authoritative: 'Authoritative: the whole domain', override: 'Override: only some names' }}
      description={
        mode === 'override'
          ? "Only the names and record types you add here are answered from this zone. Everything else, including other record types of the same names, comes from the domain's public DNS servers. Use it to point single names of a public domain at addresses in your LAN."
          : "Every name in the domain is answered here. Names without records here don't exist."
      }
    />
  );
}

// same rules as the server
export function domainError(raw: string): string | undefined {
  const d = raw.trim().replace(/\.$/, '');
  if (!d) return undefined;
  const labels = d.split('.');
  if (d.length > 253 || labels.some((l) => !/^[\p{L}\p{N}_-]{1,63}$/u.test(l)))
    return 'Enter a domain name such as home.lan: letters, digits, hyphens and underscores, with a dot between the parts and no spaces.';
  if (labels.some((l) => l.startsWith('-') || l.endsWith('-'))) return "A part of the domain name can't start or end with a hyphen.";
  return undefined;
}

function focusNewPage(old: Element | null) {
  let tries = 0;
  const t = setInterval(() => {
    const h1 = document.querySelector<HTMLElement>('main h1');
    if ((h1 && h1 !== old) || ++tries > 40) {
      clearInterval(t);
      if (h1 && h1 !== old) h1.focus({ preventScroll: true });
    }
  }, 50);
}

function AddZone({ onClose }: { onClose: () => void }) {
  const [reverse, setReverse] = useState(false);
  const [name, setName] = useState('');
  const [cidr, setCidr] = useState('');
  const [comment, setComment] = useState('');
  const [mode, setMode] = useState<ZoneMode>('authoritative');
  const [error, setError] = useState('');
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const nav = useNavigate();
  const toast = useToast();
  const zoneName = reverse ? reverseZoneFor(cidr) : name.trim();
  const nameError = reverse ? undefined : domainError(name);
  const fieldError = error || (checked ? nameError : undefined) || undefined;

  const submit = async () => {
    if (!zoneName || busy) return;
    if (nameError) {
      setChecked(true);
      return;
    }
    setBusy(true);
    try {
      const z = await api.post<Zone>('/api/zones', { name: zoneName, comment, mode: reverse ? 'authoritative' : mode });
      toast(`Zone ${z.name} added`);
      const old = document.querySelector('main h1');
      nav(`/zones/${z.id}`);
      focusNewPage(old);
    } catch (e) {
      setError(errMsg(e));
      setBusy(false);
    }
  };

  return (
    <Modal
      title='Add a zone'
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant='primary' disabled={!zoneName} loading={busy} onClick={submit}>
            Add zone
          </Button>
        </>
      }
    >
      <Tabs
        value={reverse ? 'reverse' : 'forward'}
        onValueChange={(v: string) => {
          setReverse(v === 'reverse');
          setError('');
        }}
        tabs={[
          { value: 'forward', label: 'Forward zone' },
          { value: 'reverse', label: 'Reverse zone' },
        ]}
      />
      <p className='text-lg leading-normal'>
        {reverse ? (
          <>
            Answers PTR lookups for <b className={zoneName ? '' : 'text-kumo-subtle'}>{cidr.trim() || '[network]'}</b> as <b className={zoneName ? '' : 'text-kumo-subtle'}>{zoneName || '[reverse zone]'}</b>.
          </>
        ) : (
          <>
            <b className={zoneName && !nameError ? 'wrap-anywhere' : 'text-kumo-subtle'}>{zoneName || '[domain]'}</b> is answered by every node{' '}
            {mode === 'override' ? 'for the names you add, everything else comes from upstream' : 'for all of its names'}.
          </>
        )}
      </p>
      {!reverse ? (
        <Input
          label='Domain'
          description='For example home.lan, lab.example.com or corp.internal.'
          autoFocus
          placeholder='home.lan'
          value={name}
          error={fieldError}
          aria-invalid={fieldError ? true : undefined}
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
            setName(e.target.value);
            setError('');
          }}
          onBlur={() => setChecked(!!name.trim())}
          onKeyDown={(e: React.KeyboardEvent) => e.key === 'Enter' && submit()}
        />
      ) : (
        <Input
          label='Network'
          description={zoneName ? `Creates ${zoneName}` : 'IPv4 /8, /16 or /24, or an IPv6 prefix on a nibble boundary.'}
          autoFocus
          placeholder='192.168.1.0/24'
          value={cidr}
          error={error || undefined}
          aria-invalid={error ? true : undefined}
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
            setCidr(e.target.value);
            setError('');
          }}
          onKeyDown={(e: React.KeyboardEvent) => e.key === 'Enter' && submit()}
        />
      )}
      {!reverse && <ModeField mode={mode} onChange={setMode} />}
      <Input label='Comment' required={false} value={comment} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setComment(e.target.value)} />
      <p className='text-sm text-kumo-subtle'>
        PTR answers for A and AAAA records are generated automatically. A reverse zone is only needed if you want to add PTR records by hand or serve the whole reverse range authoritatively.
      </p>
    </Modal>
  );
}

function ModeBadge({ zone }: { zone: ZoneSummary }) {
  if (zone.reverse) return <Badge variant='secondary'>Reverse</Badge>;
  if (zone.mode === 'override')
    return (
      <span title='Only its records are answered here, everything else upstream'>
        <Badge variant='info'>Override</Badge>
      </span>
    );
  return <Badge variant='secondary'>Authoritative</Badge>;
}

function ZoneIcon({ reverse }: { reverse: boolean }) {
  return <span className='grid size-8 flex-none place-items-center rounded-lg bg-kumo-recessed text-kumo-subtle [&>svg]:size-4'>{reverse ? <ArrowCounterClockwiseIcon /> : <GlobeHemisphereWestIcon />}</span>;
}

export default function Zones() {
  const { data, error, reload } = useLoad(() => api.get<ZoneSummary[]>('/api/zones'));
  const [adding, setAdding] = useState(false);
  const [q, setQ] = useState('');
  const admin = useCan('zone_admin');
  const { me } = useSession();
  const ql = q.trim().toLowerCase().replace(/\.$/, '');
  const list = data?.filter((z) => z.name.includes(ql) || z.comment.toLowerCase().includes(ql));

  return (
    <Page title='Zones' sub='Zones served by every node in the cluster. Select a zone to manage its DNS records.' docs='guides/zones-and-records'>
      <ListToolbar
        search={{ value: q, onChange: setQ, placeholder: 'Search zones' }}
        primary={
          admin && (
            <Button variant='primary' icon={<PlusIcon />} onClick={() => setAdding(true)}>
              Add zone
            </Button>
          )
        }
      >
        <TableBox>
          <BoxStrip>
            <span>
              {data ? (
                <>
                  You have <b className='font-medium text-kumo-default'>{data.length}</b> {data.length === 1 ? 'zone' : 'zones'} with{' '}
                  <b className='font-medium text-kumo-default'>{data.reduce((n, z) => n + z.records, 0)}</b> records.
                </>
              ) : (
                'Loading zones…'
              )}
            </span>
          </BoxStrip>
          {!list ? (
            <LoadState error={error} retry={reload} what='the zones' />
          ) : list.length === 0 ? (
            data?.length ? (
              <NoMatches>No zones match your search.</NoMatches>
            ) : (
              <Empty icon={<GlobeHemisphereWestIcon />} title='No zones yet'>
                {admin ? (
                  <>
                    <p>
                      Add a zone such as <code>home.lan</code> to start creating records.
                    </p>
                    <Button icon={<PlusIcon />} onClick={() => setAdding(true)}>
                      Add zone
                    </Button>
                  </>
                ) : (
                  <p>Zones are shared through groups. A user admin can add you to one.</p>
                )}
              </Empty>
            )
          ) : (
            <>
              <div className='flex flex-col gap-2 p-2 md:hidden'>
                {list.map((z) => (
                  <Link key={z.id} to={`/zones/${z.id}`} className='flex items-center gap-3 rounded-lg bg-kumo-base p-3 text-kumo-default ring ring-kumo-line hover:bg-kumo-overlay hover:no-underline'>
                    <ZoneIcon reverse={z.reverse} />
                    <span className='flex min-w-0 flex-1 flex-col gap-1'>
                      <span className='truncate font-medium'>{z.name}</span>
                      <span className='flex flex-wrap items-center gap-1.5 text-sm text-kumo-subtle'>
                        <ModeBadge zone={z} />
                        {z.records} records
                      </span>
                    </span>
                    <CaretRightIcon className='text-kumo-subtle' />
                  </Link>
                ))}
              </div>
              <div className='overflow-x-auto border-t border-kumo-fill max-md:hidden'>
                <Table>
                  <Table.Header>
                    <Table.Row>
                      <Table.Head>Zone</Table.Head>
                      <Table.Head className='w-36'>Mode</Table.Head>
                      <Table.Head className='w-28'>Records</Table.Head>
                      <Table.Head className='w-44'>Last change</Table.Head>
                      <Table.Head className='w-12'>
                        <span className='sr-only'>Open</span>
                      </Table.Head>
                    </Table.Row>
                  </Table.Header>
                  <Table.Body>
                    {list.map((z) => {
                      const level = zoneLevel(me, z.id);
                      return (
                        <Table.Row key={z.id}>
                          <Table.Cell>
                            <span className='flex min-w-0 items-center gap-3'>
                              <ZoneIcon reverse={z.reverse} />
                              <span className='min-w-0'>
                                <Link to={`/zones/${z.id}`} className='block truncate font-medium text-kumo-default'>
                                  {z.name}
                                </Link>
                                {z.comment && <span className='block truncate text-sm text-kumo-subtle'>{z.comment}</span>}
                              </span>
                              {level !== 'manage' && <ZoneLevelBadge level={level ?? 'view'} />}
                            </span>
                          </Table.Cell>
                          <Table.Cell>
                            <ModeBadge zone={z} />
                          </Table.Cell>
                          <Table.Cell>{z.records}</Table.Cell>
                          <Table.Cell className='text-kumo-subtle'>{timeAgo(z.updated_at)}</Table.Cell>
                          <Table.Cell className='text-right text-kumo-subtle'>
                            <CaretRightIcon />
                          </Table.Cell>
                        </Table.Row>
                      );
                    })}
                  </Table.Body>
                </Table>
              </div>
            </>
          )}
          {list && list.length > 0 && (
            <div className='border-t border-kumo-fill px-4 py-2.5 text-kumo-subtle'>
              Showing 1–{list.length} of {data?.length}
            </div>
          )}
        </TableBox>
      </ListToolbar>
      {adding && <AddZone onClose={() => setAdding(false)} />}
    </Page>
  );
}
