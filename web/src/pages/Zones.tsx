import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ChevronRight, Globe, Plus, RotateCcw, Search } from 'lucide-react';
import { api, timeAgo, zoneLevel, type Zone, type ZoneMode, type ZoneSummary } from '../api';
import { Empty, Field, FormError, LoadState, Modal, PageHead, errMsg, tabClass, useCan, useLoad, useSession, useToast, ZoneLevelBadge } from '../components/ui';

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
    <Field
      label='Mode'
      hint={
        mode === 'override'
          ? 'Only the names and record types you add here are answered from this zone. Everything else, including other record types of the same names, comes from the domain’s public DNS servers. Use it to point single names of a public domain at addresses in your LAN.'
          : 'Every name in the domain is answered here. Names without records here don’t exist.'
      }
    >
      <select className='input' disabled={disabled} value={mode} onChange={(e) => onChange(e.target.value as ZoneMode)}>
        <option value='authoritative'>Authoritative: the whole domain</option>
        <option value='override'>Override: only some names</option>
      </select>
    </Field>
  );
}

function AddZone({ onClose }: { onClose: () => void }) {
  const [reverse, setReverse] = useState(false);
  const [name, setName] = useState('');
  const [cidr, setCidr] = useState('');
  const [comment, setComment] = useState('');
  const [mode, setMode] = useState<ZoneMode>('authoritative');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const nav = useNavigate();
  const toast = useToast();
  const zoneName = reverse ? reverseZoneFor(cidr) : name.trim();

  const submit = async () => {
    if (!zoneName) return;
    setBusy(true);
    try {
      const z = await api.post<Zone>('/api/zones', { name: zoneName, comment, mode: reverse ? 'authoritative' : mode });
      toast(`Zone ${z.name} added`);
      nav(`/zones/${z.id}`);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title='Add a zone'
      onClose={onClose}
      footer={
        <>
          <button className='btn' onClick={onClose}>
            Cancel
          </button>
          <button className='btn btn-primary' disabled={!zoneName || busy} onClick={submit}>
            Add zone
          </button>
        </>
      }
    >
      <FormError>{error}</FormError>
      <div className='flex gap-0.5 border-b border-line'>
        <a
          href='#'
          className={tabClass(!reverse)}
          onClick={(e) => {
            e.preventDefault();
            setReverse(false);
          }}
        >
          Forward zone
        </a>
        <a
          href='#'
          className={tabClass(reverse)}
          onClick={(e) => {
            e.preventDefault();
            setReverse(true);
          }}
        >
          Reverse zone
        </a>
      </div>
      {!reverse ? (
        <Field label='Domain' hint='For example home.lan, lab.example.com or corp.internal.'>
          <input className='input' autoFocus placeholder='home.lan' value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} />
        </Field>
      ) : (
        <Field
          label='Network'
          hint={
            zoneName ? (
              <>
                Creates <code>{zoneName}</code>
              </>
            ) : (
              'IPv4 /8, /16 or /24, or an IPv6 prefix on a nibble boundary.'
            )
          }
        >
          <input className='input' autoFocus placeholder='192.168.1.0/24' value={cidr} onChange={(e) => setCidr(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} />
        </Field>
      )}
      {!reverse && <ModeField mode={mode} onChange={setMode} />}
      <Field label='Comment (optional)'>
        <input className='input' value={comment} onChange={(e) => setComment(e.target.value)} />
      </Field>
      <p className='text-small text-muted'>
        PTR answers for A and AAAA records are generated automatically. A reverse zone is only needed if you want to add PTR records by hand or serve the whole reverse range authoritatively.
      </p>
    </Modal>
  );
}

export default function Zones() {
  const { data, error, reload } = useLoad(() => api.get<ZoneSummary[]>('/api/zones'));
  const [adding, setAdding] = useState(false);
  const [q, setQ] = useState('');
  const admin = useCan('zone_admin');
  const { me } = useSession();
  const list = data?.filter((z) => z.name.includes(q.toLowerCase()));

  return (
    <div className='mx-auto flex w-full max-w-310 flex-col gap-5'>
      <PageHead
        title='Zones & records'
        sub='Zones served by every node in the cluster. Select a zone to manage its DNS records.'
        actions={
          admin && (
            <button className='btn btn-primary' onClick={() => setAdding(true)}>
              <Plus /> Add zone
            </button>
          )
        }
      />
      <div className='rounded-lg border border-line bg-surface shadow-card'>
        <div className='flex flex-wrap items-center justify-between gap-3 border-b border-line-soft px-5 py-4'>
          <div className='relative w-[320px] max-w-full [&_.input]:pl-8 [&>svg]:absolute [&>svg]:top-2.25 [&>svg]:left-2.5 [&>svg]:size-4 [&>svg]:text-faint'>
            <Search />
            <input className='input' placeholder='Search zones' aria-label='Search zones' value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <span className='text-muted text-small'>{data?.length ?? 0} zones</span>
        </div>
        {!list ? (
          <LoadState error={error} retry={reload} what='the zones' />
        ) : list.length === 0 ? (
          <Empty icon={<Globe />} title={data?.length ? 'No matching zones' : admin ? 'No zones yet' : 'No zones for you yet'}>
            {!data?.length && !admin && <p>Zones are shared through groups. A user admin can add you to one.</p>}
            {!data?.length && admin && (
              <p>
                Add a zone such as <code>home.lan</code> to start creating records.
              </p>
            )}
            {admin && !data?.length && (
              <button className='btn btn-primary' onClick={() => setAdding(true)}>
                <Plus /> Add zone
              </button>
            )}
          </Empty>
        ) : (
          list.map((z) => (
            <Link
              key={z.id}
              to={`/zones/${z.id}`}
              className='grid grid-cols-[1fr_auto_auto_auto] items-center gap-6 border-b border-line-soft px-5 py-4 text-fg last:border-b-0 hover:bg-[#fafbfc] hover:no-underline max-sm:grid-cols-[1fr_auto] max-sm:gap-x-3 max-sm:gap-y-1.5'
            >
              <div className='flex min-w-0 items-center gap-2.5 text-[15px] font-semibold max-sm:col-start-1 max-sm:row-start-1'>
                <span className={`grid size-8.5 flex-none place-items-center rounded-md [&>svg]:size-4.5 ${z.reverse ? 'bg-[#eef1f5] text-[#4a5868]' : 'bg-accent-soft text-accent'}`}>
                  {z.reverse ? <RotateCcw /> : <Globe />}
                </span>
                <div>
                  {z.name}
                  {z.comment && <div className='text-small font-normal text-muted'>{z.comment}</div>}
                </div>
              </div>
              <span className='flex gap-1.5 max-sm:col-start-1 max-sm:row-start-2 max-sm:pl-11'>
                {zoneLevel(me, z.id) !== 'manage' && <ZoneLevelBadge level={zoneLevel(me, z.id) ?? 'view'} />}
                {z.mode === 'override' && (
                  <span className='badge info' title='Only its records are answered here, everything else upstream'>
                    Override
                  </span>
                )}
                <span className='badge ok'>
                  <span className='dot ok' /> Active
                </span>
              </span>
              <span className='min-w-37.5 text-small text-muted max-sm:col-start-1 max-sm:row-start-3 max-sm:pl-11'>
                {z.records} records · updated {timeAgo(z.updated_at)}
              </span>
              <ChevronRight size={18} className='text-faint max-sm:col-start-2 max-sm:row-span-3 max-sm:row-start-1' aria-hidden />
            </Link>
          ))
        )}
      </div>
      {adding && <AddZone onClose={() => setAdding(false)} />}
    </div>
  );
}
