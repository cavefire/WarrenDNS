import { Fragment, useMemo, useState } from 'react';
import { Link, NavLink, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Download, FileText, Pencil, Plus, Search, Trash, Upload } from 'lucide-react';
import { api, atLeast, download, TTL_OPTIONS, ttlLabel, type DnsRecord, type Zone } from '../api';
import { Card, Confirm, Empty, Field, FileButton, FormError, LoadState, Loading, Notice, Toggle, errMsg, tabClass, useLoad, useToast, useZoneLevel, ZoneLevelBadge } from '../components/ui';
import { ModeField } from './Zones';

const TYPES = ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'SRV', 'NS', 'PTR', 'CAA', 'UPSTREAM'];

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

// targets that are domain names: a single label is read against the zone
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

function emptyRecord(type = 'A'): DnsRecord {
  return { id: '', name: '', type, ttl: 0, content: '', priority: 10, weight: 0, port: 0, flags: 0, tag: 'issue', no_ptr: false, comment: '' };
}

function displayContent(r: DnsRecord) {
  switch (r.type) {
    case 'MX':
      return r.content;
    case 'SRV':
      return `${r.weight} ${r.port} ${r.content}`;
    case 'CAA':
      return `${r.flags} ${r.tag} "${r.content}"`;
    case 'UPSTREAM':
      return <span className='font-sans text-muted'>Looked up upstream</span>;
    default:
      return r.content;
  }
}

function RecordEditor({ zone, initial, onDone, onDelete }: { zone: Zone; initial: DnsRecord; onDone: (r?: DnsRecord) => void; onDelete?: () => void }) {
  const [r, setR] = useState<DnsRecord>(initial);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<DnsRecord>) => setR((x) => ({ ...x, ...p }));
  const isNew = !initial.id;
  const t = r.type;

  const save = async () => {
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
    if (e.key === 'Enter' && !(e.target instanceof HTMLTextAreaElement)) save();
    if (e.key === 'Escape') onDone();
  };

  const ttl = (
    <Field label='TTL'>
      <select className='input' value={r.ttl} onChange={(e) => set({ ttl: Number(e.target.value) })}>
        {TTL_OPTIONS.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
        {!TTL_OPTIONS.some(([v]) => v === r.ttl) && <option value={r.ttl}>{r.ttl}s</option>}
      </select>
    </Field>
  );
  const num = (label: string, key: 'priority' | 'weight' | 'port' | 'flags', max: number) => (
    <Field label={label}>
      <input className='input' type='number' min={0} max={max} value={r[key]} onChange={(e) => set({ [key]: Math.max(0, Math.min(max, Number(e.target.value))) })} />
    </Field>
  );

  const contentInput =
    t === 'TXT' ? (
      <textarea className='input' rows={3} value={r.content} placeholder={PLACEHOLDER[t]} onChange={(e) => set({ content: e.target.value })} />
    ) : (
      <input className='input' value={r.content} placeholder={PLACEHOLDER[t]} onChange={(e) => set({ content: e.target.value })} />
    );

  let columns = '130px minmax(140px,1fr) minmax(200px,1.6fr) 120px';
  if (t === 'UPSTREAM') columns = '130px minmax(140px,1fr) minmax(200px,1.6fr)';
  let extra = null;
  if (t === 'MX') {
    columns = '130px minmax(140px,1fr) minmax(200px,1.4fr) 100px 120px';
    extra = num('Priority', 'priority', 65535);
  } else if (t === 'SRV') {
    columns = '130px minmax(140px,1fr) 90px 90px 90px minmax(160px,1.2fr) 120px';
  } else if (t === 'CAA') {
    columns = '130px minmax(140px,1fr) 80px 130px minmax(160px,1.4fr) 120px';
  }

  return (
    <div className='flex flex-col gap-3.5 border-b border-line bg-[#fbfcfe] px-5 py-4.5' onKeyDown={onKey}>
      <FormError>{error}</FormError>
      <div className='grid items-start gap-3 max-md:grid-cols-2 md:grid-cols-(--cols)' style={{ '--cols': columns } as React.CSSProperties}>
        <Field label='Type'>
          <select className='input' value={t} disabled={!isNew} onChange={(e) => setR({ ...emptyRecord(e.target.value), name: r.name, ttl: r.ttl, comment: r.comment })}>
            {TYPES.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        </Field>
        <Field label='Name' hint={t === 'SRV' ? 'e.g. _ldap._tcp' : 'Use @ for the zone apex'}>
          <input className='input' autoFocus placeholder='@' value={r.name} onChange={(e) => set({ name: e.target.value })} />
        </Field>
        {t === 'SRV' && (
          <>
            {num('Priority', 'priority', 65535)}
            {num('Weight', 'weight', 65535)}
            {num('Port', 'port', 65535)}
          </>
        )}
        {t === 'CAA' && (
          <>
            {num('Flags', 'flags', 255)}
            <Field label='Tag'>
              <select className='input' value={r.tag} onChange={(e) => set({ tag: e.target.value })}>
                <option value='issue'>issue</option>
                <option value='issuewild'>issuewild</option>
                <option value='iodef'>iodef</option>
              </select>
            </Field>
          </>
        )}
        {t === 'UPSTREAM' ? (
          <p className='pt-5.5 text-small leading-[1.45] text-muted max-md:col-span-2 max-md:pt-0'>
            Queries for this name are always sent to your forwarders or upstream resolvers, even when a wildcard or another record in this zone would match. Use <code>*.name</code> for all names below it too.
          </p>
        ) : (
          <>
            <Field label={CONTENT_LABEL[t]} hint={NAME_TARGETS.includes(t) ? 'A single name like www is in this zone, a name with a dot is used as it is' : undefined}>
              {contentInput}
            </Field>
            {extra}
            {ttl}
          </>
        )}
      </div>
      <div className='grid grid-cols-[minmax(200px,1fr)_auto] items-start gap-3 max-sm:grid-cols-1'>
        <Field label='Comment (optional)'>
          <input className='input' value={r.comment} placeholder='Shown in the table, not served in DNS' onChange={(e) => set({ comment: e.target.value })} />
        </Field>
        {(t === 'A' || t === 'AAAA') && (
          <div className='flex min-w-0 flex-col gap-1.25 [&>label]:text-small [&>label]:font-semibold [&>label]:text-muted pb-1.5'>
            <span className='text-small font-semibold text-muted'>Reverse lookup</span>
            <Toggle checked={!r.no_ptr} onChange={(v) => set({ no_ptr: !v })} label='Answer PTR automatically' />
          </div>
        )}
      </div>
      <div className='flex items-center gap-2'>
        {onDelete && (
          <button className='btn btn-danger' onClick={onDelete}>
            <Trash /> Delete
          </button>
        )}
        <span className='flex-1' />
        <button className='btn' onClick={() => onDone()}>
          Cancel
        </button>
        <button className='btn btn-primary' disabled={busy} onClick={save}>
          {busy ? 'Saving…' : 'Save'}
        </button>
      </div>
    </div>
  );
}

function Records({ zone, reload }: { zone: Zone; reload: () => void }) {
  const admin = atLeast(useZoneLevel(zone.id), 'edit');
  const toast = useToast();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState<{ ids: string[]; label: string } | null>(null);

  const records = useMemo(() => {
    const ql = q.toLowerCase();
    const order = (r: DnsRecord) => TYPES.indexOf(r.type);
    return zone.records
      .filter((r) => (!typeFilter || r.type === typeFilter) && (!ql || r.name.includes(ql) || r.content.toLowerCase().includes(ql) || r.comment.toLowerCase().includes(ql)))
      .sort((a, b) => (a.name === '@' ? -1 : b.name === '@' ? 1 : a.name.localeCompare(b.name)) || order(a) - order(b) || a.content.localeCompare(b.content));
  }, [zone.records, q, typeFilter]);

  const usedTypes = TYPES.filter((t) => zone.records.some((r) => r.type === t));
  const allSelected = records.length > 0 && records.every((r) => selected.has(r.id));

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

  return (
    <>
      {!admin && <Notice>You can view this zone. Changing records needs Edit access from one of your groups, or the Zone admin permission.</Notice>}
      <Card
        title='DNS records'
        sub={
          zone.mode === 'override' ? (
            <>
              Every node answers these names in <b>{zone.name}</b> itself; all other names are looked up upstream. Changes reach all nodes within a second.
            </>
          ) : (
            <>
              Records for <b>{zone.name}</b> are answered authoritatively by every node. Changes reach all nodes within a second.
            </>
          )
        }
      >
        <div className='flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-4'>
          <div className='flex flex-wrap items-center gap-2.5 flex-1'>
            <div className='relative [&>svg]:absolute [&>svg]:top-2.25 [&>svg]:left-2.5 [&>svg]:size-4 [&>svg]:text-faint [&_.input]:pl-8 max-w-105 flex-[1_1_260px]'>
              <Search />
              <input className='input' placeholder='Search by name, content or comment' aria-label='Search records' value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            <select className='input w-32.5' value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} aria-label='Filter by type'>
              <option value=''>All types</option>
              {usedTypes.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
            {admin && selected.size > 0 && (
              <button className='btn btn-danger' onClick={() => setConfirm({ ids: [...selected], label: `${selected.size} selected records` })}>
                <Trash /> Delete {selected.size}
              </button>
            )}
          </div>
          {admin && (
            <button
              className='btn btn-primary'
              onClick={() => {
                setAdding(true);
                setEditing(null);
              }}
            >
              <Plus /> Add record
            </button>
          )}
        </div>
        {adding && (
          <RecordEditor
            zone={zone}
            initial={emptyRecord()}
            onDone={(r) => {
              setAdding(false);
              if (r) {
                toast(`${r.type} record ${r.name} added`);
                reload();
              }
            }}
          />
        )}
        {zone.records.length === 0 && !adding ? (
          <Empty icon={<FileText />} title='No records yet'>
            <p>
              Add an A record such as <code>nas &rarr; 192.168.1.10</code>, or import a zone file.
            </p>
          </Empty>
        ) : (
          <div className='overflow-x-auto'>
            <table className='tbl'>
              <thead>
                <tr>
                  {admin && (
                    <th className='w-8.5'>
                      <input type='checkbox' aria-label='Select all' checked={allSelected} onChange={() => setSelected(allSelected ? new Set() : new Set(records.map((r) => r.id)))} />
                    </th>
                  )}
                  <th className='w-22.5'>Type</th>
                  <th>Name</th>
                  <th>Content</th>
                  <th className='w-22.5'>Priority</th>
                  <th className='w-30'>Reverse</th>
                  <th className='w-20'>TTL</th>
                  <th className='w-20'>
                    <span className='sr-only'>Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {records.map((r) => (
                  <Fragment key={r.id}>
                    <tr className={`hover:bg-[#fafbfc] ${editing === r.id ? 'bg-[#fbfcfe]' : ''}`}>
                      {admin && (
                        <td className='w-8.5'>
                          <input
                            type='checkbox'
                            aria-label={`Select ${r.name}`}
                            checked={selected.has(r.id)}
                            onChange={() => {
                              const s = new Set(selected);
                              if (s.has(r.id)) s.delete(r.id);
                              else s.add(r.id);
                              setSelected(s);
                            }}
                          />
                        </td>
                      )}
                      <td>
                        <span className='badge type'>{r.type}</span>
                      </td>
                      <td className='min-w-40'>
                        <b>{r.name === '@' ? zone.name : r.name}</b>
                        {r.name !== '@' && <span className='text-faint'>.{zone.name}</span>}
                        {r.comment && <div className='text-small text-muted'>{r.comment}</div>}
                      </td>
                      <td className='max-w-115 min-w-40 font-mono text-small break-all'>{displayContent(r)}</td>
                      <td className='text-faint'>{r.type === 'MX' || r.type === 'SRV' ? r.priority : '-'}</td>
                      <td>{r.type === 'A' || r.type === 'AAAA' ? r.no_ptr ? <span className='badge'>Off</span> : <span className='badge accent'>Auto PTR</span> : <span className='text-faint'>-</span>}</td>
                      <td className='text-faint'>{r.type === 'UPSTREAM' ? '-' : ttlLabel(r.ttl)}</td>
                      <td className='text-right whitespace-nowrap'>
                        {admin && (
                          <button
                            className='btn btn-ghost btn-sm'
                            onClick={() => {
                              setEditing(editing === r.id ? null : r.id);
                              setAdding(false);
                            }}
                          >
                            <Pencil /> Edit
                          </button>
                        )}
                      </td>
                    </tr>
                    {editing === r.id && (
                      <tr>
                        <td className='p-0' colSpan={admin ? 8 : 7}>
                          <RecordEditor
                            zone={zone}
                            initial={r}
                            onDelete={() => setConfirm({ ids: [r.id], label: `the ${r.type} record ${r.name === '@' ? zone.name : `${r.name}.${zone.name}`}` })}
                            onDone={(saved) => {
                              setEditing(null);
                              if (saved) {
                                toast('Record saved');
                                reload();
                              }
                            }}
                          />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
                {records.length === 0 && (
                  <tr>
                    <td colSpan={8} className='text-faint text-center p-6'>
                      No records match the filter.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {confirm && (
        <Confirm title='Delete records' onClose={() => setConfirm(null)} onConfirm={() => doDelete(confirm.ids)}>
          Delete {confirm.label}? Clients stop receiving the answer once their cached copy expires.
        </Confirm>
      )}
    </>
  );
}

function ZoneSettings({ zone, reload }: { zone: Zone; reload: () => void }) {
  const admin = atLeast(useZoneLevel(zone.id), 'manage');
  const toast = useToast();
  const nav = useNavigate();
  const [z, setZ] = useState(zone);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const set = (p: Partial<Zone>) => setZ((x) => ({ ...x, ...p }));
  const save = async () => {
    setBusy(true);
    try {
      await api.patch(`/api/zones/${zone.id}`, {
        comment: z.comment,
        primary_ns: z.primary_ns,
        admin_email: z.admin_email,
        refresh: z.refresh,
        retry: z.retry,
        expire: z.expire,
        minimum_ttl: z.minimum_ttl,
        mode: z.mode,
      });
      toast('Zone settings saved');
      reload();
    } catch (e) {
      toast(errMsg(e), true);
    } finally {
      setBusy(false);
    }
  };
  const numField = (label: string, key: 'refresh' | 'retry' | 'expire' | 'minimum_ttl', hint: string) => (
    <Field label={label} hint={hint}>
      <input className='input' type='number' disabled={!admin} value={z[key]} onChange={(e) => set({ [key]: Number(e.target.value) })} />
    </Field>
  );
  return (
    <>
      {!admin && <Notice>You can view these settings. Changing them needs Manage access from one of your groups, or the Zone admin permission.</Notice>}
      <Card
        title='Zone settings'
        sub={
          <>
            Serial <code>{zone.serial}</code> increases automatically with every change.
          </>
        }
      >
        <div className='flex flex-col gap-2.5 p-5'>
          {!zone.name.endsWith('.arpa') && <ModeField mode={z.mode} disabled={!admin} onChange={(mode) => set({ mode })} />}
          <Field label='Comment'>
            <input className='input' disabled={!admin} value={z.comment} onChange={(e) => set({ comment: e.target.value })} />
          </Field>
          <h3 className='mt-3 border-t border-line-soft pt-4'>Start of authority (SOA)</h3>
          <div className='grid gap-4 grid-cols-2 max-[1100px]:grid-cols-1'>
            <Field label='Primary nameserver'>
              <input className='input' disabled={!admin} value={z.primary_ns} onChange={(e) => set({ primary_ns: e.target.value })} />
            </Field>
            <Field label='Responsible person (e-mail)'>
              <input className='input' disabled={!admin} value={z.admin_email} onChange={(e) => set({ admin_email: e.target.value })} />
            </Field>
          </div>
          <div className='grid gap-4 grid-cols-4 max-[1100px]:grid-cols-2 max-sm:grid-cols-1'>
            {numField('Refresh', 'refresh', 'seconds')}
            {numField('Retry', 'retry', 'seconds')}
            {numField('Expire', 'expire', 'seconds')}
            {numField('Negative TTL', 'minimum_ttl', 'how long NXDOMAIN is cached')}
          </div>
        </div>
        {admin && (
          <div className='flex items-center justify-end gap-2 rounded-b-lg border-t border-line-soft bg-surface-2 px-5 py-3'>
            <button className='btn btn-primary' disabled={busy} onClick={save}>
              Save
            </button>
          </div>
        )}
      </Card>
      {admin && (
        <Card
          title='Delete zone'
          sub={`Removes ${zone.name} and all ${zone.records.length} records from every node. This cannot be undone, but the audit log keeps a copy.`}
          actions={
            <button className='btn btn-danger' onClick={() => setConfirm(true)}>
              <Trash /> Delete zone
            </button>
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
    </>
  );
}

type Fetched = DnsRecord & { exists: boolean };

function ImportFromServer({ zone, reload }: { zone: Zone; reload: () => void }) {
  const toast = useToast();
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

  return (
    <Card
      title='Import from a DNS server'
      sub={
        <>
          Reads the records of <b>{zone.name}</b> from another server, for example the provider that hosts the domain today. A zone transfer returns every record; most providers refuse it, and the records are
          then found by asking for common names. You review them before anything is saved.
        </>
      }
    >
      <form className='p-5 flex flex-col gap-2.5' onSubmit={read}>
        <div className='flex flex-wrap items-end gap-2.5'>
          <Field label='DNS server' hint='Host name or IP address, optionally with :port'>
            <input className='input w-75' placeholder='ns1.provider.net or 192.0.2.53' value={server} onChange={(e) => setServer(e.target.value)} required />
          </Field>
          <Field label='Method'>
            <select className='input w-70' value={method} onChange={(e) => setMethod(e.target.value)}>
              <option value='auto'>Zone transfer, else scan common names</option>
              <option value='axfr'>Zone transfer (AXFR) only</option>
              <option value='scan'>Scan common names only</option>
            </select>
          </Field>
          <button className='btn btn-primary' disabled={busy || !server.trim()}>
            {busy && !result ? 'Reading…' : 'Read records'}
          </button>
        </div>
      </form>
      {result && (
        <>
          <div className='p-5 flex flex-col gap-2.5 pt-0'>
            <Notice warn={!!result.note}>
              {result.method === 'axfr' ? (
                <>
                  Zone transfer from <span className='font-mono text-small'>{result.server}</span>: {result.records.length} records.
                </>
              ) : (
                <>
                  Scan of <span className='font-mono text-small'>{result.server}</span>: {result.records.length} records found.
                </>
              )}
              {result.skipped > 0 && <> {result.skipped} records of unsupported types were left out.</>}
              {result.note && <div className='mt-1'>{result.note}</div>}
            </Notice>
          </div>
          {result.records.length > 0 && (
            <>
              <div className='overflow-x-auto'>
                <table className='tbl'>
                  <thead>
                    <tr>
                      <th className='w-8.5'>
                        <input
                          type='checkbox'
                          aria-label='Select all'
                          checked={picked.size === result.records.length}
                          onChange={(e) => setPicked(e.target.checked ? new Set(result.records.map((_, i) => i)) : new Set())}
                        />
                      </th>
                      <th className='w-22.5'>Type</th>
                      <th>Name</th>
                      <th>Content</th>
                      <th className='w-22.5'>Priority</th>
                      <th className='w-20'>TTL</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.records.map((r, i) => (
                      <tr key={i} className='hover:bg-[#fafbfc] cursor-pointer' onClick={() => toggle(i)}>
                        <td className='w-8.5'>
                          <input type='checkbox' checked={picked.has(i)} onChange={() => toggle(i)} onClick={(e) => e.stopPropagation()} aria-label={`Import ${r.name} ${r.type}`} />
                        </td>
                        <td>
                          <span className='badge type'>{r.type}</span>
                        </td>
                        <td>
                          <b>{r.name === '@' ? zone.name : r.name}</b>
                          {r.name !== '@' && <span className='text-faint'>.{zone.name}</span>}
                          {r.exists && <span className='badge ml-2'>Already in zone</span>}
                        </td>
                        <td className='max-w-115 min-w-40 font-mono text-small break-all'>{displayContent(r)}</td>
                        <td className='text-faint'>{r.type === 'MX' || r.type === 'SRV' ? r.priority : '-'}</td>
                        <td className='text-faint'>{ttlLabel(r.ttl)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className='flex items-center justify-end gap-2 rounded-b-lg border-t border-line-soft bg-surface-2 px-5 py-3'>
                <span className='text-small text-muted'>
                  {picked.size} of {result.records.length} selected
                </span>
                <span className='flex-1' />
                <button className='btn' onClick={() => setResult(null)}>
                  Discard
                </button>
                <button className='btn btn-primary' disabled={busy || picked.size === 0} onClick={save}>
                  Import {picked.size} records
                </button>
              </div>
            </>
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
  const imp = async () => {
    setBusy(true);
    try {
      const r = await api.post<{ added: number; duplicates: number; skipped: number }>(`/api/zones/${zone.id}/import`, text);
      toast(`Imported ${r.added} records (${r.duplicates} already present, ${r.skipped} skipped)`);
      setText('');
      reload();
    } catch (e) {
      toast(errMsg(e), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Card
        title='Export'
        sub={`Download ${zone.name} as a standard BIND zone file.`}
        actions={
          <button className='btn' onClick={() => download(`/api/zones/${zone.id}/export`, `${zone.name}.zone`)}>
            <Download /> Export zone file
          </button>
        }
      />
      {admin && <ImportFromServer zone={zone} reload={reload} />}
      {admin && (
        <Card
          title='Import a zone file'
          sub={
            <>
              Paste a zone file. Relative names are read against <code>{zone.name}.</code>; records that already exist are skipped, SOA is ignored.
            </>
          }
        >
          <div className='p-5 flex flex-col gap-2.5'>
            <textarea
              className='input'
              rows={12}
              placeholder={`$TTL 300\nnas      IN A     192.168.1.10\nprinter  IN A     192.168.1.20\nwww      IN CNAME nas`}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <div className='flex flex-wrap items-center gap-2.5'>
              <FileButton accept='.zone,.txt,.db' onFile={async (f) => setText(await f.text())}>
                <Upload /> Choose file
              </FileButton>
              <span className='flex-1' />
              <button className='btn btn-primary' disabled={!text.trim() || busy} onClick={imp}>
                Import records
              </button>
            </div>
          </div>
        </Card>
      )}
    </>
  );
}

export default function ZoneDetail() {
  const { id } = useParams();
  const { data: zone, error, reload } = useLoad(() => api.get<Zone>(`/api/zones/${id}`), [id]);
  const level = useZoneLevel(id);
  if (!zone)
    return error ? (
      <div className='mx-auto flex w-full max-w-310 flex-col gap-5'>
        <LoadState error={error} retry={reload} what='the zone' />
        <Link to='/zones' className='text-center'>
          Back to all zones
        </Link>
      </div>
    ) : (
      <Loading />
    );
  const tab = (to: string, label: string) => (
    <NavLink end to={`/zones/${zone.id}${to}`} className={({ isActive }) => tabClass(isActive)}>
      {label}
    </NavLink>
  );
  return (
    <div className='mx-auto flex w-full max-w-310 flex-col gap-5'>
      <div>
        <Link to='/zones' className='text-small flex flex-wrap items-center gap-1 mb-2.5'>
          <ArrowLeft size={14} /> All zones
        </Link>
        <div className='flex flex-wrap items-center gap-2.5 justify-between'>
          <div className='flex flex-wrap items-center gap-3'>
            <h1>{zone.name}</h1>
            {zone.mode === 'override' && (
              <span className='badge info' title='Only the records of this zone are answered here, all other names are looked up upstream'>
                Override
              </span>
            )}
            <span className='badge ok'>
              <span className='dot ok' /> Active
            </span>
            {level && level !== 'manage' && <ZoneLevelBadge level={level} />}
          </div>
          <span className='text-muted text-small'>
            {zone.records.length} records · serial {zone.serial}
          </span>
        </div>
        {zone.comment && <p className='text-muted mt-1.5'>{zone.comment}</p>}
      </div>
      <div className='flex gap-0.5 overflow-x-auto border-b border-line'>
        {tab('', 'DNS records')}
        {tab('/settings', 'Zone settings')}
        {tab('/import-export', 'Import & export')}
      </div>
      <Routes>
        <Route index element={<Records zone={zone} reload={reload} />} />
        <Route path='settings' element={<ZoneSettings key={zone.serial} zone={zone} reload={reload} />} />
        <Route path='import-export' element={<ImportExport zone={zone} reload={reload} />} />
      </Routes>
    </div>
  );
}
