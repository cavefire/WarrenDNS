import { Fragment, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import { Badge, Button, Checkbox, Collapsible, Input, LinkButton, Select, Table } from '@cloudflare/kumo';
import { ArrowsLeftRightIcon, CaretDownIcon, CaretRightIcon, ChatCircleTextIcon, DownloadSimpleIcon, FileTextIcon, PlusIcon, TrashIcon, UploadSimpleIcon } from '@phosphor-icons/react';
import { api, atLeast, download, TTL_OPTIONS, ttlLabel, type DnsRecord, type Zone } from '../api';
import { RowMenu } from '../components/Crud';
import {
  Card,
  Confirm,
  Dash,
  DocsLink,
  Empty,
  errMsg,
  Field,
  FileButton,
  FormError,
  ListToolbar,
  NoMatches,
  Loading,
  LoadState,
  Modal,
  Notice,
  Page,
  SaveFooter,
  TableBox,
  Toggle,
  TypeBadge,
  useLoad,
  useToast,
  useZoneLevel,
  wholeNumber,
  ZoneLevelBadge,
  fromStart,
  BoxStrip,
} from '../components/ui';
import { ModeField } from './Zones';

const TYPES = ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'SRV', 'NS', 'PTR', 'CAA', 'UPSTREAM'];
const DOCS = 'guides/zones-and-records';

const CONTENT_LABEL: Record<string, string> = {
  A: 'IPv4 address',
  AAAA: 'IPv6 address',
  CNAME: 'Target',
  MX: 'Mail server',
  TXT: 'Content',
  SRV: 'Target',
  NS: 'Nameserver',
  PTR: 'Domain name',
  CAA: 'Value',
};

const NAME_TARGETS = ['CNAME', 'MX', 'SRV', 'NS', 'PTR'];

const PLACEHOLDER: Record<string, string> = {
  A: '192.168.1.10',
  AAAA: 'fd00::10',
  CNAME: 'server.home.lan',
  MX: 'mail.home.lan',
  TXT: 'v=spf1 -all',
  SRV: 'dc1.home.lan',
  NS: 'ns1.home.lan',
  PTR: 'host.home.lan',
  CAA: 'letsencrypt.org',
};

const TTL_ITEMS = TTL_OPTIONS.map(([value, label]) => ({ value, label }));

function emptyRecord(type = 'A'): DnsRecord {
  return { id: '', name: '', type, ttl: 0, content: '', priority: 10, weight: 0, port: 0, flags: 0, tag: 'issue', no_ptr: false, comment: '' };
}

function fqdn(name: string, zone: string) {
  const n = name.trim();
  if (!n || n === '@') return zone;
  return n.endsWith('.') ? n.slice(0, -1) : `${n}.${zone}`;
}

function target(content: string, zone: string, type: string) {
  const c = content.trim();
  if (!NAME_TARGETS.includes(type) || !c) return c;
  if (c.endsWith('.')) return c.slice(0, -1);
  return c.includes('.') ? c : `${c}.${zone}`;
}

function displayContent(r: DnsRecord) {
  switch (r.type) {
    case 'MX':
      return (
        <>
          <span className='text-kumo-subtle'>{r.priority} </span>
          {r.content}
        </>
      );
    case 'SRV':
      return (
        <>
          <span className='text-kumo-subtle'>
            {r.priority} {r.weight} {r.port}{' '}
          </span>
          {r.content}
        </>
      );
    case 'CAA':
      return `${r.flags} ${r.tag} "${r.content}"`;
    case 'UPSTREAM':
      return <span className='font-sans text-kumo-subtle'>Looked up upstream</span>;
    default:
      return r.content;
  }
}

function contentText(r: DnsRecord) {
  switch (r.type) {
    case 'MX':
      return `${r.priority} ${r.content}`;
    case 'SRV':
      return `${r.priority} ${r.weight} ${r.port} ${r.content}`;
    case 'CAA':
      return `${r.flags} ${r.tag} "${r.content}"`;
    case 'UPSTREAM':
      return '';
    default:
      return r.content;
  }
}

function RecordName({ name, zone }: { name: string; zone: string }) {
  if (name === '@' || !name) return <span className='min-w-0 wrap-anywhere'>{zone}</span>;
  return (
    <span className='min-w-0 wrap-anywhere'>
      {name}
      <span className='text-kumo-subtle'>.{zone}</span>
    </span>
  );
}

function ReverseStatus({ r }: { r: DnsRecord }) {
  if (r.type !== 'A' && r.type !== 'AAAA') return <Dash />;
  return (
    <span className={`flex items-center gap-1.5 text-sm whitespace-nowrap ${r.no_ptr ? 'text-kumo-subtle' : ''}`}>
      <ArrowsLeftRightIcon size={16} className={r.no_ptr ? 'text-kumo-inactive' : 'text-kumo-link'} weight='bold' />
      {r.no_ptr ? 'Off' : 'Auto PTR'}
    </span>
  );
}

function Preview({ r, zone }: { r: DnsRecord; zone: string }) {
  const b = (v: ReactNode, ph: string) => (v ? <b className='font-semibold wrap-anywhere'>{v}</b> : <b className='font-semibold text-kumo-subtle'>[{ph}]</b>);
  const name = b(r.name.trim() ? fqdn(r.name, zone) : zone, 'name');
  const t = b(target(r.content, zone, r.type), CONTENT_LABEL[r.type]?.toLowerCase() ?? 'value');
  let text: ReactNode;
  switch (r.type) {
    case 'A':
    case 'AAAA':
      text = (
        <>
          {name} points to {t}
          {r.no_ptr ? '.' : ', and reverse lookups for the address answer with the name.'}
        </>
      );
      break;
    case 'CNAME':
      text = (
        <>
          {name} is an alias of {t}.
        </>
      );
      break;
    case 'MX':
      text = (
        <>
          Mail for {name} is delivered to {t} with priority {b(String(r.priority), 'priority')}.
        </>
      );
      break;
    case 'TXT':
      text = (
        <>
          {name} returns the text {b(r.content && `"${r.content}"`, 'content')}.
        </>
      );
      break;
    case 'SRV':
      text = (
        <>
          {name} is served by {t} on port {b(r.port ? String(r.port) : '', 'port')}.
        </>
      );
      break;
    case 'NS':
      text = (
        <>
          {name} is delegated to {t}.
        </>
      );
      break;
    case 'PTR':
      text = (
        <>
          {name} points back to {t}.
        </>
      );
      break;
    case 'CAA':
      text = (
        <>
          {r.tag === 'iodef' ? (
            <>Certificate problems for {name} are reported to </>
          ) : (
            <>
              {name} allows {r.tag === 'issuewild' ? 'wildcard certificates' : 'certificates'} from{' '}
            </>
          )}
          {b(r.content, 'value')}.
        </>
      );
      break;
    default:
      text = <>Queries for {name} always go to your forwarders or upstream resolvers, even when a wildcard in this zone would match.</>;
  }
  return <p className='text-lg leading-normal'>{text}</p>;
}

type NumKey = 'priority' | 'weight' | 'port' | 'flags';
const NUM_MAX: Record<NumKey, number> = { priority: 65535, weight: 65535, port: 65535, flags: 255 };
const NUM_KEYS: Record<string, NumKey[]> = { MX: ['priority'], SRV: ['priority', 'weight', 'port'], CAA: ['flags'] };

const numError = (raw: string, k: NumKey) => wholeNumber(raw, { min: 0, max: NUM_MAX[k] }) ?? '';

type NumState = { raw: (k: NumKey) => string; error: (k: NumKey) => string; set: (k: NumKey, v: string) => void };

function RecordFields({ r, set, setType, nums, isNew, stacked }: { r: DnsRecord; set: (p: Partial<DnsRecord>) => void; setType: (t: string) => void; nums: NumState; isNew: boolean; stacked?: boolean }) {
  const t = r.type;
  const num = (label: string, key: NumKey) => (
    <div className={stacked ? '' : 'w-24'}>
      <Input
        label={label}
        type='number'
        inputMode='numeric'
        min={0}
        max={NUM_MAX[key]}
        className='w-full'
        value={nums.raw(key)}
        error={nums.error(key) || undefined}
        aria-invalid={nums.error(key) ? true : undefined}
        onChange={(e: React.ChangeEvent<HTMLInputElement>) => nums.set(key, e.target.value)}
      />
    </div>
  );
  return (
    <div className={`flex gap-4 ${stacked ? 'flex-col' : 'flex-wrap items-start'}`}>
      <div className={stacked ? '' : 'w-28'}>
        <Select
          label='Type'
          className='w-full'
          value={t}
          disabled={!isNew}
          onValueChange={(v: string | null) => v && setType(v)}
          items={Object.fromEntries(TYPES.map((x) => [x, x === 'UPSTREAM' ? 'UPSTREAM' : x]))}
        />
      </div>
      <div className={stacked ? '' : 'min-w-36 flex-1'}>
        <Input
          label='Name'
          description={t === 'SRV' ? 'For example _ldap._tcp' : 'Use @ for the zone apex'}
          autoFocus
          ref={fromStart}
          className='w-full'
          placeholder='@'
          value={r.name}
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => set({ name: e.target.value })}
        />
      </div>
      {t === 'SRV' && (
        <>
          {num('Priority', 'priority')}
          {num('Weight', 'weight')}
          {num('Port', 'port')}
        </>
      )}
      {t === 'CAA' && (
        <>
          {num('Flags', 'flags')}
          <div className='w-32'>
            <Select label='Tag' className='w-full' value={r.tag} onValueChange={(v: string | null) => v && set({ tag: v })} items={{ issue: 'issue', issuewild: 'issuewild', iodef: 'iodef' }} />
          </div>
        </>
      )}
      {t !== 'UPSTREAM' && (
        <div className={stacked ? '' : 'min-w-48 flex-[1.4]'}>
          <Field label={CONTENT_LABEL[t]} hint={NAME_TARGETS.includes(t) ? 'A single name like www is in this zone, a name with a dot is used as it is' : undefined}>
            {t === 'TXT' ? (
              <textarea className='input' rows={2} value={r.content} placeholder={PLACEHOLDER[t]} onChange={(e) => set({ content: e.target.value })} />
            ) : (
              <input className='input' value={r.content} placeholder={PLACEHOLDER[t]} onChange={(e) => set({ content: e.target.value })} />
            )}
          </Field>
        </div>
      )}
      {t === 'MX' && num('Priority', 'priority')}
      {(t === 'A' || t === 'AAAA') && (
        <div className='flex flex-col gap-2'>
          <span className='text-base font-medium'>Reverse lookup</span>
          <div className='flex h-9 items-center'>
            <Toggle checked={!r.no_ptr} onChange={(v) => set({ no_ptr: !v })} label='Auto PTR' />
          </div>
          <span className={`text-sm text-kumo-subtle ${stacked ? '' : 'max-w-44'}`}>Reverse lookups for the address answer with this name.</span>
        </div>
      )}
      {t !== 'UPSTREAM' && (
        <div className={stacked ? '' : 'w-28'}>
          <Select
            label='TTL'
            className='w-full'
            value={r.ttl}
            onValueChange={(v: number | null) => v !== null && set({ ttl: v })}
            items={TTL_OPTIONS.some(([v]) => v === r.ttl) ? TTL_ITEMS : [...TTL_ITEMS, { value: r.ttl, label: `${r.ttl}s` }]}
          />
        </div>
      )}
    </div>
  );
}

function RecordAttributes({ r, set }: { r: DnsRecord; set: (p: Partial<DnsRecord>) => void }) {
  const [open, setOpen] = useState(!!r.comment);
  return (
    <Collapsible.Root open={open} onOpenChange={setOpen} className='border-t border-kumo-hairline pt-3'>
      <div className='flex items-center gap-2'>
        <Collapsible.Trigger className='flex cursor-pointer items-center gap-2 font-medium'>
          {open ? <CaretDownIcon size={14} /> : <CaretRightIcon size={14} />}
          Record attributes
        </Collapsible.Trigger>
        <DocsLink path={DOCS} compact label='About record attributes' />
      </div>
      <Collapsible.Panel className='flex flex-col gap-3 pt-3'>
        <p className='text-sm text-kumo-subtle'>These fields don't affect DNS resolution. They are shown in the table and kept in exports.</p>
        <Input label='Comment' required={false} value={r.comment} placeholder='What this record is for' onChange={(e: React.ChangeEvent<HTMLInputElement>) => set({ comment: e.target.value })} />
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}

function useRecordForm(zone: Zone, initial: DnsRecord, onDone: (r?: DnsRecord) => void, canSave: (r: DnsRecord) => boolean = () => true) {
  const [r, setR] = useState<DnsRecord>(initial);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const isNew = !initial.id;
  const dirty = JSON.stringify(r) !== JSON.stringify(initial);
  const set = (p: Partial<DnsRecord>) => setR((x) => ({ ...x, ...p }));
  const [raw, setRaw] = useState<Partial<Record<NumKey, string>>>({});
  const setType = (type: string) => {
    setRaw({});
    setR((x) => ({ ...emptyRecord(type), name: x.name, ttl: x.ttl, comment: x.comment }));
  };
  const nums: NumState = {
    raw: (k) => raw[k] ?? String(r[k]),
    error: (k) => numError(raw[k] ?? String(r[k]), k),
    set: (k, v) => {
      setRaw((x) => ({ ...x, [k]: v }));
      if (!numError(v, k)) set({ [k]: Number(v) });
    },
  };
  const valid = canSave(r) && !(NUM_KEYS[r.type] ?? []).some((k) => nums.error(k));
  const save = async () => {
    if (!valid) return;
    if (!dirty && !isNew) return onDone();
    setBusy(true);
    setError('');
    try {
      const body = { ...r, name: r.name.trim() || '@' };
      const saved = isNew ? await api.post<DnsRecord>(`/api/zones/${zone.id}/records`, body) : await api.put<DnsRecord>(`/api/zones/${zone.id}/records/${r.id}`, body);
      onDone(saved);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && e.target instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'submit'].includes(e.target.type)) {
      e.preventDefault();
      if (!busy && valid) save();
    }
    if (e.key === 'Escape') onDone();
  };
  return { r, set, setType, nums, valid, error, busy, dirty, isNew, save, onKey };
}

const recordValid = (r: DnsRecord) => (r.type === 'UPSTREAM' ? !!r.name.trim() : !!r.content.trim());

function InlineEditor({ zone, initial, onDone, onDelete, stacked }: { zone: Zone; initial: DnsRecord; onDone: (r?: DnsRecord) => void; onDelete: () => void; stacked?: boolean }) {
  const f = useRecordForm(zone, initial, onDone, recordValid);
  return (
    <div className='flex flex-col gap-4 border-l-3 border-l-kumo-brand bg-kumo-elevated p-4' onKeyDown={f.onKey}>
      <FormError>{f.error}</FormError>
      <RecordFields r={f.r} set={f.set} setType={f.setType} nums={f.nums} isNew={false} stacked={stacked} />
      <RecordAttributes r={f.r} set={f.set} />
      <div className='flex flex-wrap items-center gap-2'>
        <Button variant='secondary-destructive' icon={<TrashIcon />} onClick={onDelete}>
          Delete
        </Button>
        <span className='flex-1' />
        <Button onClick={() => onDone()}>Cancel</Button>
        <Button variant='primary' disabled={!f.dirty || !f.valid} loading={f.busy} onClick={f.save}>
          Save
        </Button>
      </div>
    </div>
  );
}

function AddRecord({ zone, onDone }: { zone: Zone; onDone: (r?: DnsRecord) => void }) {
  const f = useRecordForm(zone, emptyRecord(zone.name.endsWith('.arpa') ? 'PTR' : 'A'), onDone, recordValid);
  return (
    <Modal
      wide
      title='Add record'
      onClose={() => onDone()}
      footer={
        <>
          <Button onClick={() => onDone()}>Cancel</Button>
          <Button variant='primary' disabled={!f.valid} loading={f.busy} onClick={f.save}>
            Save
          </Button>
        </>
      }
    >
      <div className='flex flex-col gap-4' onKeyDown={f.onKey}>
        <Preview r={f.r} zone={zone.name} />
        <FormError>{f.error}</FormError>
        <RecordFields r={f.r} set={f.set} setType={f.setType} nums={f.nums} isNew />
        {f.r.type === 'UPSTREAM' && (
          <p className='text-sm text-kumo-subtle'>
            Use <code>*.name</code> to send all names below it upstream too.
          </p>
        )}
        <RecordAttributes r={f.r} set={f.set} />
      </div>
    </Modal>
  );
}

function ModeLabel({ zone }: { zone: Zone }) {
  return (
    <span className='sm:hidden'>
      <Badge variant='outline'>{zone.mode === 'override' ? 'Override' : zone.name.endsWith('.arpa') ? 'Reverse' : 'Authoritative'}</Badge>
    </span>
  );
}

function Records({ zone, reload }: { zone: Zone; reload: () => void }) {
  const level = useZoneLevel(zone.id);
  const admin = atLeast(level, 'edit');
  const toast = useToast();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [typeFilter, setTypeFilter] = useState('all');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState<{ ids: string[]; label: string } | null>(null);

  const records = useMemo(() => {
    const ql = q.trim().toLowerCase().replace(/\.$/, '');
    const order = (r: DnsRecord) => TYPES.indexOf(r.type);
    const apex = (r: DnsRecord) => (!r.name || r.name === '@' ? 0 : 1);
    const matches = (r: DnsRecord) =>
      !ql || r.name.toLowerCase().includes(ql) || fqdn(r.name, zone.name).toLowerCase().includes(ql) || r.content.toLowerCase().includes(ql) || r.comment.toLowerCase().includes(ql);
    return zone.records
      .filter((r) => (typeFilter === 'all' || r.type === typeFilter) && matches(r))
      .sort((a, b) => apex(a) - apex(b) || a.name.localeCompare(b.name) || order(a) - order(b) || a.content.localeCompare(b.content));
  }, [zone.records, zone.name, q, typeFilter]);

  const usedTypes = TYPES.filter((t) => zone.records.some((r) => r.type === t));
  const allSelected = records.length > 0 && records.every((r) => selected.has(r.id));
  const someSelected = records.some((r) => selected.has(r.id));
  const dups = useMemo(() => {
    const seen = new Map<string, number>();
    for (const r of zone.records) {
      const k = `${r.type} ${fqdn(r.name, zone.name)}`;
      seen.set(k, (seen.get(k) ?? 0) + 1);
    }
    return seen;
  }, [zone.records, zone.name]);
  const noun = (r: DnsRecord) => {
    const fq = fqdn(r.name, zone.name);
    const c = contentText(r);
    const both = c && (dups.get(`${r.type} ${fq}`) ?? 0) > 1;
    return `${r.type} record ${fq}${both ? `, ${c}` : ''}`;
  };
  const label = (r: DnsRecord) => `the ${noun(r)}`;

  const doDelete = async (ids: string[]) => {
    try {
      if (ids.length === 1) await api.del(`/api/zones/${zone.id}/records/${ids[0]}`);
      else await api.post(`/api/zones/${zone.id}/records/bulk-delete`, { ids });
      toast(ids.length === 1 ? 'Record deleted' : `${ids.length} records deleted`);
      setSelected(new Set());
      setEditing(null);
      reload();
    } catch (e) {
      toast(errMsg(e), true);
    }
  };
  const toggleSel = (id: string) => {
    const s = new Set(selected);
    if (s.has(id)) s.delete(id);
    else s.add(id);
    setSelected(s);
  };
  const refocus = useRef<{ id: string; afterReload: boolean } | null>(null);
  useEffect(() => {
    const f = refocus.current;
    if (!f || editing) return;
    const els = document.querySelectorAll<HTMLElement>(`[data-edit-record="${CSS.escape(f.id)}"]`);
    const el = [...els].find((e) => e.getClientRects().length);
    (el?.matches('button') ? el : el?.querySelector('button'))?.focus();
    if (f.afterReload) f.afterReload = false;
    else refocus.current = null;
  }, [editing, zone.records]);
  const toggleEdit = (id: string) => {
    refocus.current = editing === id ? { id, afterReload: false } : null;
    setEditing(editing === id ? null : id);
  };
  const done = (saved?: DnsRecord) => {
    if (editing) refocus.current = { id: editing, afterReload: !!saved };
    setEditing(null);
    if (saved) {
      toast('Record saved');
      reload();
    }
  };
  // PTR answers come from A/AAAA in forward zones, nothing to show here
  const showReverse = !zone.name.endsWith('.arpa');
  const cols = (admin ? 7 : 5) + (showReverse ? 1 : 0);
  const autoPtr = showReverse && zone.records.some((r) => r.type === 'A' || r.type === 'AAAA');

  return (
    <Page
      title={
        <>
          DNS records for <span className='wrap-anywhere'>{zone.name}</span>
        </>
      }
      sub={
        zone.mode === 'override'
          ? 'Every node answers the names below itself; all other names in the domain are looked up upstream. Changes reach all nodes within a second.'
          : 'Records are answered authoritatively by every node in the cluster. Changes reach all nodes within a second.'
      }
      meta={
        <>
          <ModeLabel zone={zone} />
          {level && level !== 'manage' && <ZoneLevelBadge level={level} />}
        </>
      }
      docs={DOCS}
    >
      {!admin && <Notice>You can view this zone. Changing records needs Edit access from one of your groups, or the Zone admin permission.</Notice>}
      {zone.mode === 'override' && (
        <Notice title='This zone overrides a public domain'>
          Only the names and record types listed here are answered from this zone. <b>Everything else</b>, including other record types of the same names, comes from the domain's public DNS servers.
        </Notice>
      )}

      <ListToolbar
        search={{ value: q, onChange: setQ, placeholder: 'Search DNS records' }}
        filters={
          <div className='w-36 max-sm:flex-1'>
            <Select
              aria-label='Filter by type'
              className='w-full'
              value={typeFilter}
              onValueChange={(v: string | null) => setTypeFilter(v ?? 'all')}
              items={[{ value: 'all', label: 'All types' }, ...usedTypes.map((t) => ({ value: t, label: t }))]}
            />
          </div>
        }
        actions={
          <>
            {admin && someSelected && (
              <Button variant='secondary-destructive' icon={<TrashIcon />} onClick={() => setConfirm({ ids: [...selected], label: `${selected.size} selected records` })}>
                Delete {selected.size}
              </Button>
            )}
            {admin && (
              <LinkButton variant='secondary' href={`/zones/${zone.id}/import-export`} icon={<UploadSimpleIcon />} className='max-sm:flex-1'>
                Import
              </LinkButton>
            )}
            <Button icon={<DownloadSimpleIcon />} className='max-sm:flex-1' onClick={() => download(`/api/zones/${zone.id}/export`, `${zone.name}.zone`)}>
              Export
            </Button>
          </>
        }
        primary={
          admin && (
            <Button variant='primary' icon={<PlusIcon />} onClick={() => setAdding(true)}>
              Add record
            </Button>
          )
        }
      >
        <TableBox>
          <BoxStrip>
            <span>
              This zone has <b className='font-medium text-kumo-default'>{zone.records.length}</b> {zone.records.length === 1 ? 'record' : 'records'}. Serial{' '}
              <b className='font-medium text-kumo-default'>{zone.serial}</b> increases with every change.
              {autoPtr && ' Auto PTR: reverse lookups for the address of an A or AAAA record answer with its name.'}
            </span>
          </BoxStrip>
          {zone.records.length === 0 ? (
            <Empty icon={<FileTextIcon />} title='No records yet'>
              <p>
                {admin ? (
                  <>
                    Add an A record such as <code>nas → 192.168.1.10</code>, or import a zone file.
                  </>
                ) : (
                  'Records added to this zone are listed here.'
                )}
              </p>
              {admin && (
                <Button icon={<PlusIcon />} onClick={() => setAdding(true)}>
                  Add record
                </Button>
              )}
            </Empty>
          ) : records.length === 0 ? (
            <NoMatches>{q.trim() ? 'No records match your search.' : 'No records match the filter.'}</NoMatches>
          ) : (
            <>
              <div className='flex flex-col gap-2 border-t border-kumo-fill p-2 md:hidden'>
                {records.map((r) => (
                  <article key={r.id} className='overflow-hidden rounded-lg bg-kumo-elevated shadow-xs ring ring-kumo-line'>
                    <button
                      type='button'
                      className='grid w-full cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-lg border-b border-kumo-line bg-kumo-base p-3 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-kumo-brand'
                      aria-expanded={editing === r.id}
                      data-edit-record={r.id}
                      disabled={!admin}
                      onClick={() => toggleEdit(r.id)}
                    >
                      {admin && <span className='sr-only'>Edit </span>}
                      <span className='col-start-1 row-start-1 flex'>
                        <TypeBadge type={r.type} />
                      </span>
                      <span className='sr-only'> record, </span>
                      <span className='col-span-2 row-start-2 flex min-w-0 font-medium'>
                        <RecordName name={r.name} zone={zone.name} />
                      </span>
                      <span className='sr-only'>, </span>
                      <span className='col-span-2 row-start-3 font-mono text-sm wrap-anywhere'>{displayContent(r)}</span>
                      {showReverse && (r.type === 'A' || r.type === 'AAAA') && (
                        <>
                          <span className='sr-only'>, reverse lookup </span>
                          <span className='col-start-2 row-start-1'>
                            <ReverseStatus r={r} />
                          </span>
                        </>
                      )}
                    </button>
                    {editing === r.id ? (
                      <InlineEditor zone={zone} initial={r} stacked onDone={done} onDelete={() => setConfirm({ ids: [r.id], label: label(r) })} />
                    ) : (
                      <div className='flex items-center gap-2 px-3 py-2 text-sm text-kumo-subtle'>
                        <span className='flex-none'>TTL {r.type === 'UPSTREAM' ? '—' : ttlLabel(r.ttl)}</span>
                        <span className='flex-1' />
                        {r.comment && (
                          <span className='flex min-w-0 items-center gap-1.5'>
                            <ChatCircleTextIcon size={16} className='flex-none' aria-hidden />
                            <span className='min-w-0 wrap-break-word'>{r.comment}</span>
                          </span>
                        )}
                        {admin && <CaretRightIcon size={14} className='flex-none' />}
                      </div>
                    )}
                  </article>
                ))}
              </div>

              <div className='overflow-x-auto border-t border-kumo-fill max-md:hidden'>
                <Table>
                  <Table.Header>
                    <Table.Row>
                      {admin && (
                        <Table.Head className='w-11'>
                          <Checkbox
                            aria-label='Select all'
                            checked={allSelected}
                            indeterminate={someSelected && !allSelected}
                            onCheckedChange={() => setSelected(allSelected ? new Set() : new Set(records.map((r) => r.id)))}
                          />
                        </Table.Head>
                      )}
                      <Table.Head className='w-24'>Type</Table.Head>
                      <Table.Head className='min-w-40'>Name</Table.Head>
                      <Table.Head className='min-w-52'>Content</Table.Head>
                      {showReverse && <Table.Head className='w-32 whitespace-nowrap'>Reverse lookup</Table.Head>}
                      <Table.Head className='w-24'>TTL</Table.Head>
                      <Table.Head className='w-48'>Comment</Table.Head>
                      {admin && (
                        <Table.Head className='w-14' sticky='right'>
                          <span className='sr-only'>Actions</span>
                        </Table.Head>
                      )}
                    </Table.Row>
                  </Table.Header>
                  <Table.Body>
                    {records.map((r) => (
                      <Fragment key={r.id}>
                        <Table.Row variant={selected.has(r.id) || editing === r.id ? 'selected' : 'default'}>
                          {admin && (
                            <Table.Cell>
                              <Checkbox aria-label={`Select ${noun(r)}`} checked={selected.has(r.id)} onCheckedChange={() => toggleSel(r.id)} />
                            </Table.Cell>
                          )}
                          <Table.Cell>
                            <TypeBadge type={r.type} />
                          </Table.Cell>
                          <Table.Cell className='max-w-72'>
                            <span className='flex min-w-0'>
                              <RecordName name={r.name} zone={zone.name} />
                            </span>
                          </Table.Cell>
                          <Table.Cell className='max-w-96 font-mono text-sm wrap-anywhere'>{displayContent(r)}</Table.Cell>
                          {showReverse && (
                            <Table.Cell>
                              <ReverseStatus r={r} />
                            </Table.Cell>
                          )}
                          <Table.Cell>{r.type === 'UPSTREAM' ? <Dash /> : ttlLabel(r.ttl)}</Table.Cell>
                          <Table.Cell className='max-w-48'>{r.comment ? <span className='block text-kumo-subtle wrap-break-word'>{r.comment}</span> : <Dash />}</Table.Cell>
                          {admin && (
                            <Table.Cell sticky='right' className='text-right'>
                              <span className='inline-flex' data-edit-record={r.id}>
                                <RowMenu label={noun(r)} onEdit={() => toggleEdit(r.id)} onDelete={() => setConfirm({ ids: [r.id], label: label(r) })} />
                              </span>
                            </Table.Cell>
                          )}
                        </Table.Row>
                        {editing === r.id && (
                          <tr>
                            <td colSpan={cols} className='border-b border-kumo-fill p-0'>
                              <div className='sticky left-0 max-w-[calc(100vw-2rem)]'>
                                <InlineEditor zone={zone} initial={r} onDone={done} onDelete={() => setConfirm({ ids: [r.id], label: label(r) })} />
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    ))}
                  </Table.Body>
                </Table>
              </div>
            </>
          )}
          {zone.records.length > 0 && (
            <div className='border-t border-kumo-fill px-4 py-2.5 text-kumo-subtle'>
              Showing {records.length ? `1–${records.length}` : 0} of {zone.records.length}
            </div>
          )}
        </TableBox>
      </ListToolbar>
      {adding && (
        <AddRecord
          zone={zone}
          onDone={(r) => {
            setAdding(false);
            if (r) {
              toast(`${r.type} record ${r.name} added`);
              reload();
            }
          }}
        />
      )}
      {confirm && (
        <Confirm title='Delete records' onClose={() => setConfirm(null)} onConfirm={() => doDelete(confirm.ids)}>
          Delete {confirm.label}? Clients stop receiving the answer once their cached copy expires.
        </Confirm>
      )}
    </Page>
  );
}

const SOA_NUMS = [
  { key: 'refresh', label: 'Refresh', hint: 'Seconds', max: 2147483647 },
  { key: 'retry', label: 'Retry', hint: 'Seconds', max: 2147483647 },
  { key: 'expire', label: 'Expire', hint: 'Seconds', max: 2147483647 },
  { key: 'minimum_ttl', label: 'Negative TTL', hint: 'Seconds NXDOMAIN answers are cached', max: 86400 },
] as const;
type SoaKey = (typeof SOA_NUMS)[number]['key'];

// PATCH only touches the fields sent
const ZONE_CARDS = {
  general: { text: ['mode', 'comment'], nums: [] },
  soa: { text: ['primary_ns', 'admin_email'], nums: SOA_NUMS.map((n) => n.key) },
} satisfies Record<string, { text: ('mode' | 'comment' | 'primary_ns' | 'admin_email')[]; nums: SoaKey[] }>;
type ZoneCard = keyof typeof ZONE_CARDS;
const ZONE_CARD_KEYS = Object.keys(ZONE_CARDS) as ZoneCard[];
type ZoneDraft = Pick<Zone, 'mode' | 'comment' | 'primary_ns' | 'admin_email'> & Record<SoaKey, string>;
const zoneDraft = (zone: Zone, card?: ZoneCard): Partial<ZoneDraft> =>
  Object.fromEntries((card ? [card] : ZONE_CARD_KEYS).flatMap((c) => [...ZONE_CARDS[c].text.map((k) => [k, zone[k]]), ...ZONE_CARDS[c].nums.map((k: SoaKey) => [k, String(zone[k])])]));
const soaError = (d: ZoneDraft, key: SoaKey) => wholeNumber(d[key], { min: 1, max: SOA_NUMS.find((n) => n.key === key)!.max, unit: 'seconds' });
const zoneCardInvalid = (card: ZoneCard, d: ZoneDraft) => ZONE_CARDS[card].nums.some((k: SoaKey) => soaError(d, k));
const zoneCardDirty = (card: ZoneCard, d: ZoneDraft, zone: Zone) =>
  zoneCardInvalid(card, d) || ZONE_CARDS[card].text.some((k) => d[k] !== zone[k]) || ZONE_CARDS[card].nums.some((k: SoaKey) => d[k].trim() !== String(zone[k]));

function ZoneSettings({ zone, reload }: { zone: Zone; reload: () => Promise<void> }) {
  const admin = atLeast(useZoneLevel(zone.id), 'manage');
  const toast = useToast();
  const nav = useNavigate();
  const uid = useId();
  const [d, setD] = useState(() => zoneDraft(zone) as ZoneDraft);
  const [busy, setBusy] = useState<ZoneCard | null>(null);
  const [saved, setSaved] = useState<ZoneCard | null>(null);
  const [resetting, setResetting] = useState<ZoneCard | null>(null);
  const [base, setBase] = useState(zone);
  if (base !== zone) {
    setBase(zone);
    setD(Object.assign({ ...d }, ...ZONE_CARD_KEYS.filter((c) => c === resetting || !zoneCardDirty(c, d, base)).map((c) => zoneDraft(zone, c))));
    setResetting(null);
  }
  const [confirm, setConfirm] = useState(false);
  const set = (p: Partial<ZoneDraft>) => {
    setD((x) => ({ ...x, ...p }));
    setSaved(null);
  };
  const errors = Object.fromEntries(SOA_NUMS.map(({ key }) => [key, soaError(d, key)])) as Record<SoaKey, string | undefined>;
  const statusId = (card: ZoneCard) => `${uid}-${card}-status`;
  const focusStatus = (card: ZoneCard) => document.getElementById(statusId(card))?.focus();
  const discard = (card: ZoneCard) => {
    setD({ ...d, ...zoneDraft(zone, card) });
    setSaved(null);
    focusStatus(card);
  };
  const save = async (card: ZoneCard) => {
    if (zoneCardInvalid(card, d)) return;
    setBusy(card);
    try {
      await api.patch(`/api/zones/${zone.id}`, Object.fromEntries([...ZONE_CARDS[card].text.map((k) => [k, d[k]]), ...ZONE_CARDS[card].nums.map((k: SoaKey) => [k, Number(d[k].trim())])]));
      toast('Zone settings saved');
      setResetting(card);
      await reload();
      setSaved(card);
      focusStatus(card);
    } catch (e) {
      toast(errMsg(e), true);
    } finally {
      setBusy(null);
    }
  };
  const footer = (card: ZoneCard) =>
    admin && (
      <SaveFooter
        id={statusId(card)}
        dirty={zoneCardDirty(card, d, zone)}
        invalid={zoneCardInvalid(card, d)}
        busy={busy === card}
        saved={saved === card}
        onSave={() => save(card)}
        onDiscard={() => discard(card)}
      />
    );
  return (
    <Page title='Zone settings' sub={`How ${zone.name} is served and what its SOA record says.`} docs={DOCS}>
      {!admin && <Notice>You can view these settings. Changing them needs Manage access from one of your groups, or the Zone admin permission.</Notice>}
      <Card title='General' docs={DOCS} footer={footer('general')}>
        {!zone.name.endsWith('.arpa') && <ModeField mode={d.mode} disabled={!admin} onChange={(mode) => set({ mode })} />}
        <Field label='Comment' optional>
          <input className='input' disabled={!admin} value={d.comment} onChange={(e) => set({ comment: e.target.value })} />
        </Field>
      </Card>
      <Card
        title='Start of authority (SOA)'
        footer={footer('soa')}
        sub={
          <>
            Serial <code>{zone.serial}</code> increases automatically with every change.
          </>
        }
      >
        <div className='grid grid-cols-2 gap-4 max-sm:grid-cols-1'>
          <Field label='Primary nameserver'>
            <input className='input' disabled={!admin} value={d.primary_ns} onChange={(e) => set({ primary_ns: e.target.value })} />
          </Field>
          <Field label='Responsible person (e-mail)'>
            <input className='input' disabled={!admin} value={d.admin_email} onChange={(e) => set({ admin_email: e.target.value })} />
          </Field>
        </div>
        <div className='grid grid-cols-4 items-start gap-4 max-lg:grid-cols-2 max-sm:grid-cols-1'>
          {SOA_NUMS.map(({ key, label, hint, max }) => (
            <Field key={key} label={label} hint={hint} error={errors[key]}>
              <input
                className={`input ${errors[key] ? 'invalid' : ''}`}
                type='number'
                inputMode='numeric'
                min={1}
                max={max}
                required
                disabled={!admin}
                value={d[key]}
                onChange={(e) => set({ [key]: e.target.value })}
              />
            </Field>
          ))}
        </div>
      </Card>
      {admin && (
        <Card
          title='Delete zone'
          sub={`Removes ${zone.name} and all ${zone.records.length} records from every node. This cannot be undone, but the audit log keeps a copy.`}
          actions={
            <Button variant='secondary-destructive' size='sm' icon={<TrashIcon />} onClick={() => setConfirm(true)}>
              Delete zone
            </Button>
          }
        />
      )}
      {confirm && (
        <Confirm
          title={`Delete ${zone.name}?`}
          onClose={() => setConfirm(false)}
          onConfirm={async () => {
            await api.del(`/api/zones/${zone.id}`);
            toast(`Zone ${zone.name} deleted`);
            nav('/zones');
          }}
        >
          All {zone.records.length} records of {zone.name} will stop resolving on every node.
        </Confirm>
      )}
    </Page>
  );
}

type Fetched = DnsRecord & { exists: boolean };

type ImportError = { line: number | null; detail: string };

// server says "zone file: proto error: … at line 4", keep just the parser part
function readImportError(msg: string): ImportError {
  const m = /\bline[:\s]+(\d+)/i.exec(msg);
  let detail = msg.replace(/^zone file:\s*/i, '').replace(/^(proto error|lexer error|network address parse error|data encoding error):\s*/i, '');
  detail = detail.trim() || msg;
  return { line: m ? Number(m[1]) : null, detail: detail[0].toUpperCase() + detail.slice(1) };
}

function ImportFromServer({ zone, reload }: { zone: Zone; reload: () => void }) {
  const toast = useToast();
  const formId = useId();
  const [server, setServer] = useState('');
  const [method, setMethod] = useState('auto');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ method: string; server: string; note: string | null; skipped: number; records: Fetched[] } | null>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());

  const read = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setResult(null);
    try {
      const r = await api.post<NonNullable<typeof result>>(`/api/zones/${zone.id}/fetch`, { server, method });
      setResult(r);
      setPicked(new Set(r.records.map((x, i) => (x.exists ? -1 : i)).filter((i) => i >= 0)));
    } catch (err) {
      toast(errMsg(err), true);
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!result) return;
    setBusy(true);
    try {
      const records = result.records.filter((_, i) => picked.has(i)).map(({ exists: _e, ...r }) => r);
      const r = await api.post<{ added: number; duplicates: number }>(`/api/zones/${zone.id}/records/batch`, { records, source: `${result.method} from ${result.server}` });
      toast(`Imported ${r.added} records${r.duplicates ? ` (${r.duplicates} already present)` : ''}`);
      setResult(null);
      reload();
    } catch (err) {
      toast(errMsg(err), true);
    } finally {
      setBusy(false);
    }
  };

  const toggle = (i: number) => {
    const s = new Set(picked);
    if (s.has(i)) s.delete(i);
    else s.add(i);
    setPicked(s);
  };

  const reviewing = !!result && result.records.length > 0;
  return (
    <Card
      title='Import from a DNS server'
      docs={DOCS}
      flush
      footer={
        reviewing ? (
          <>
            <span className='mr-auto text-kumo-subtle'>
              {picked.size} of {result.records.length} selected
            </span>
            <Button onClick={() => setResult(null)}>Discard</Button>
            <Button variant='primary' disabled={picked.size === 0} loading={busy} onClick={save}>
              Import {picked.size} records
            </Button>
          </>
        ) : (
          <Button type='submit' form={formId} variant='primary' disabled={!server.trim()} loading={busy}>
            Read records
          </Button>
        )
      }
      sub={
        <>
          Reads the records of <b className='font-medium text-kumo-default'>{zone.name}</b> from another server, for example the provider that hosts the domain today. A zone transfer returns every record; most
          providers refuse it, and the records are then found by asking for common names. You review them before anything is saved.
        </>
      }
    >
      <form id={formId} className='grid grid-cols-2 items-start gap-4 p-4 max-sm:grid-cols-1' onSubmit={read}>
        <Field label='DNS server' hint='Host name or IP address, optionally with :port'>
          <input className='input' placeholder='ns1.provider.net or 192.0.2.53' value={server} onChange={(e) => setServer(e.target.value)} required />
        </Field>
        <Select
          label='Method'
          className='w-full'
          value={method}
          onValueChange={(v: string | null) => v && setMethod(v)}
          items={{ auto: 'Zone transfer, else scan common names', axfr: 'Zone transfer (AXFR) only', scan: 'Scan common names only' }}
        />
      </form>
      {result && (
        <>
          <div className='px-4 pb-4'>
            <Notice warn={!!result.note}>
              {result.method === 'axfr' ? (
                <>
                  Zone transfer from <span className='font-mono text-sm'>{result.server}</span>: {result.records.length} records.
                </>
              ) : (
                <>
                  Scan of <span className='font-mono text-sm'>{result.server}</span>: {result.records.length} records found.
                </>
              )}
              {result.skipped > 0 && <> {result.skipped} records of unsupported types were left out.</>}
              {result.note && <div className='mt-1'>{result.note}</div>}
            </Notice>
          </div>
          {result.records.length > 0 && (
            <div className='overflow-x-auto border-t border-kumo-fill'>
              <Table>
                <Table.Header>
                  <Table.Row>
                    <Table.Head className='w-11'>
                      <Checkbox
                        aria-label='Select all'
                        checked={picked.size === result.records.length}
                        indeterminate={picked.size > 0 && picked.size < result.records.length}
                        onCheckedChange={(c: boolean) => setPicked(c ? new Set(result.records.map((_, i) => i)) : new Set())}
                      />
                    </Table.Head>
                    <Table.Head className='w-24'>Type</Table.Head>
                    <Table.Head>Name</Table.Head>
                    <Table.Head>Content</Table.Head>
                    <Table.Head className='w-24'>TTL</Table.Head>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {result.records.map((r, i) => (
                    <Table.Row key={i} variant={picked.has(i) ? 'selected' : 'default'}>
                      <Table.Cell>
                        <Checkbox checked={picked.has(i)} onCheckedChange={() => toggle(i)} aria-label={`Import ${r.type} record ${fqdn(r.name, zone.name)}${r.content ? ` ${r.content}` : ''}`} />
                      </Table.Cell>
                      <Table.Cell>
                        <TypeBadge type={r.type} />
                      </Table.Cell>
                      <Table.Cell>
                        <span className='flex items-center gap-2'>
                          <RecordName name={r.name} zone={zone.name} />
                          {r.exists && <Badge variant='outline'>Already in zone</Badge>}
                        </span>
                      </Table.Cell>
                      <Table.Cell className='max-w-96 font-mono text-sm wrap-anywhere'>{displayContent(r)}</Table.Cell>
                      <Table.Cell>{ttlLabel(r.ttl)}</Table.Cell>
                    </Table.Row>
                  ))}
                </Table.Body>
              </Table>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

function ImportExport({ zone, reload }: { zone: Zone; reload: () => void }) {
  const admin = atLeast(useZoneLevel(zone.id), 'edit');
  const toast = useToast();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [importError, setImportError] = useState<ImportError | null>(null);
  const imp = async () => {
    setBusy(true);
    setImportError(null);
    try {
      const r = await api.post<{ added: number; duplicates: number; skipped: number }>(`/api/zones/${zone.id}/import`, text);
      toast(`Imported ${r.added} records (${r.duplicates} already present, ${r.skipped} skipped)`);
      setText('');
      reload();
    } catch (e) {
      setImportError(readImportError(errMsg(e)));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Page title='Import & export' sub={`Move the records of ${zone.name} in and out as BIND zone files, or copy them from another DNS server.`} docs={DOCS}>
      <Card
        title='Export'
        sub={`Download ${zone.name} as a standard BIND zone file.`}
        footer={
          <Button icon={<DownloadSimpleIcon />} onClick={() => download(`/api/zones/${zone.id}/export`, `${zone.name}.zone`).catch((e) => toast(errMsg(e), true))}>
            Export zone file
          </Button>
        }
      />
      {admin && <ImportFromServer zone={zone} reload={reload} />}
      {admin && (
        <Card
          title='Import a zone file'
          footer={
            <>
              <FileButton
                accept='.zone,.txt,.db'
                icon={<UploadSimpleIcon />}
                onFile={async (f) => {
                  setText(await f.text());
                  setImportError(null);
                }}
              >
                Choose file
              </FileButton>
              <Button variant='primary' disabled={!text.trim()} loading={busy} onClick={imp}>
                Import records
              </Button>
            </>
          }
          sub={
            <>
              Paste a zone file. Relative names are read against <code>{zone.name}.</code>; records that already exist are skipped, SOA is ignored.
            </>
          }
        >
          {importError && (
            <div id='zone-file-error'>
              <FormError>
                <span className='flex flex-col gap-1'>
                  <span className='font-medium'>{importError.line ? `Line ${importError.line} could not be read. Nothing was imported.` : 'The zone file could not be read. Nothing was imported.'}</span>
                  <span className='font-mono text-sm wrap-anywhere'>{importError.detail}</span>
                </span>
              </FormError>
            </div>
          )}
          <textarea
            className={`input ${importError ? 'invalid' : ''}`}
            rows={12}
            aria-label='Zone file'
            aria-invalid={importError ? true : undefined}
            aria-describedby={importError ? 'zone-file-error' : undefined}
            placeholder={`$TTL 300\nnas      IN A     192.168.1.10\nprinter  IN A     192.168.1.20\nwww      IN CNAME nas`}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setImportError(null);
            }}
          />
        </Card>
      )}
    </Page>
  );
}

export default function ZoneDetail() {
  const { id } = useParams();
  const { data: zone, error, reload } = useLoad(() => api.get<Zone>(`/api/zones/${id}`), [id]);
  if (!zone)
    return error ? (
      <Page title='Zone'>
        <TableBox>
          <LoadState error={error} retry={reload} what='the zone' />
        </TableBox>
        <Link to='/zones' className='text-center'>
          Back to all zones
        </Link>
      </Page>
    ) : (
      <Loading />
    );
  return (
    <Routes>
      <Route index element={<Records zone={zone} reload={reload} />} />
      <Route path='settings' element={<ZoneSettings zone={zone} reload={reload} />} />
      <Route path='import-export' element={<ImportExport zone={zone} reload={reload} />} />
      <Route
        path='*'
        element={
          <Page title='Not found'>
            <TableBox>
              <Empty icon={<FileTextIcon />} title='This page does not exist'>
                <p>
                  <Link to={`/zones/${zone.id}`}>Back to the records of {zone.name}</Link>
                </p>
              </Empty>
            </TableBox>
          </Page>
        }
      />
    </Routes>
  );
}
