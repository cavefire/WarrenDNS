import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Search } from 'lucide-react';
import { api, type LookupResult } from '../api';
import { Card, Field, FormError, PageHead, errMsg, sentence } from '../components/ui';

const STATUS: Record<string, [string, string]> = {
  local: ['info', 'Answered from a local zone'],
  blocked: ['danger', 'Blocked'],
  cached: ['ok', 'Answered from cache'],
  forwarded: ['accent', 'Answered by a conditional forwarder'],
  upstream: ['', 'Answered by an upstream resolver'],
  refused: ['warn', 'Refused'],
  error: ['warn', 'Failed'],
};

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

  const [badge, label] = res ? (STATUS[res.status] ?? ['', res.status]) : ['', ''];
  return (
    <div className='mx-auto flex w-full max-w-[1240px] flex-col gap-5'>
      <PageHead title='Lookup tool' sub='Resolve a name the way a given client would, and see every step: access control, local zones, client policy, blocking, forwarders, cache and upstreams.' />
      <div className='rounded-lg border border-line bg-surface shadow-card'>
        <div className='p-5'>
          <div className='grid grid-cols-[minmax(220px,2fr)_120px_minmax(160px,1fr)_auto] items-start gap-3 max-md:grid-cols-1' onKeyDown={(e) => e.key === 'Enter' && run()}>
            <Field label='Name'>
              <input className='input' autoFocus placeholder='nas.home.lan or ads.example.com' value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field label='Type'>
              <select className='input' value={type} onChange={(e) => setType(e.target.value)}>
                {['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'SRV', 'NS', 'PTR', 'SOA', 'CAA', 'HTTPS'].map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </Field>
            <Field label='As client'>
              <input className='input' placeholder='127.0.0.1' value={client} onChange={(e) => setClient(e.target.value)} />
            </Field>
            <button className='btn btn-primary self-end' disabled={busy || !name.trim()} onClick={run}>
              <Search /> Look up
            </button>
          </div>
        </div>
      </div>
      <FormError>{error}</FormError>
      {res && (
        <>
          <Card
            title={
              <span className='flex flex-wrap items-center gap-2.5'>
                <span className={`badge ${badge}`}>{sentence(res.status)}</span>
                {label}
              </span>
            }
            actions={
              <span className='text-muted text-small'>
                {res.rcode}
                {res.authoritative && ' · Authoritative'}
                {res.authentic_data && ' · DNSSEC validated'}
              </span>
            }
          >
            <ol>
              {res.steps.map((s, i) => (
                <li key={i} className='grid grid-cols-[110px_1fr] items-baseline gap-3.5 border-b border-line-soft px-5 py-2.5 last:border-b-0'>
                  <span className='text-[11.5px] font-semibold tracking-[.05em] text-muted uppercase'>{s.stage}</span>
                  <span>{s.detail}</span>
                </li>
              ))}
            </ol>
          </Card>
          <Card title='Answer'>
            {res.answers.length === 0 && res.authority.length === 0 ? (
              <div className='p-5 text-muted'>No records ({res.rcode}).</div>
            ) : (
              <div className='overflow-x-auto'>
                <table className='tbl'>
                  <thead>
                    <tr>
                      <th>Section</th>
                      <th>Name</th>
                      <th>Type</th>
                      <th className='text-right tabular-nums'>TTL</th>
                      <th>Data</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...res.answers.map((r) => ['Answer', r] as const), ...res.authority.map((r) => ['Authority', r] as const)].map(([sec, r], i) => (
                      <tr key={i} className='hover:bg-[#fafbfc]'>
                        <td className='text-faint'>{sec}</td>
                        <td className='font-mono text-small'>{r.name}</td>
                        <td>
                          <span className='badge type'>{r.type}</span>
                        </td>
                        <td className='text-right tabular-nums'>{r.ttl}</td>
                        <td className='font-mono text-small break-all max-w-[460px]'>{r.data}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
