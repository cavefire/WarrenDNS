import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { Download, FileUp, RefreshCw, Trash, Upload } from 'lucide-react';
import { api, type CertInfo, type HostCertInfo, type TlsInfo } from '../api';
import { Card, Confirm, Field, FileButton, FormError, LoadState, Modal, Notice, PageHead, ReadOnlyNotice, Toggle, errMsg, sentence, useCan, useLoad, useToast } from '../components/ui';

const day = (s: string) => new Date(s).toLocaleDateString();
const when = (s: string) => new Date(s).toLocaleString();

function timeLeft(c: CertInfo) {
  const ms = new Date(c.not_after).getTime() - Date.now();
  const days = Math.floor(ms / 86_400_000);
  if (ms < 0) return <span className='badge danger'>Expired</span>;
  const total = new Date(c.not_after).getTime() - new Date(c.not_before).getTime();
  // renewal kicks in at 1/3 left, warn below 1/4
  const cls = ms < total / 4 ? 'warn' : 'ok';
  if (days < 2) return <span className={`badge ${cls}`}>{Math.max(1, Math.floor(ms / 3_600_000))} h left</span>;
  return <span className={`badge ${cls}`}>{days} days left</span>;
}

const lifetime = (c: CertInfo) => Math.round((new Date(c.not_after).getTime() - new Date(c.not_before).getTime()) / 86_400_000);

const lines = (s: string) => s.split(/[\s,]+/).filter(Boolean);

function PemField({ label, placeholder, accept, value, onChange }: { label: string; placeholder: string; accept: string; value: string; onChange: (v: string) => void }) {
  const id = useId();
  return (
    <div className='flex min-w-0 flex-col gap-1.25'>
      <div className='flex min-h-7 items-center justify-between gap-2'>
        <label htmlFor={id} className='text-small font-semibold text-muted'>
          {label}
        </label>
        <FileButton className='btn btn-ghost btn-sm' accept={accept} onFile={(f) => f.text().then(onChange)}>
          <FileUp /> Choose file
        </FileButton>
      </div>
      <textarea id={id} className='input text-xs' rows={9} placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

async function downloadCsr(host: string) {
  const pem = await api.text(`/api/tls/hosts/${encodeURIComponent(host)}/csr`);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([pem], { type: 'application/pkcs10' }));
  a.download = `${host}.csr`;
  a.click();
  URL.revokeObjectURL(a.href);
}

function UploadModal({ host, onClose, onDone }: { host: HostCertInfo; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [chain, setChain] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const upload = async () => {
    setBusy(true);
    try {
      const info = await api.put<CertInfo & { warning?: string | null }>(`/api/tls/hosts/${encodeURIComponent(host.name)}/certificate`, { chain_pem: chain });
      toast(`Certificate for ${host.name} installed (${info.names.join(', ')})`);
      if (info.warning) toast(`Check the names: ${info.warning}`, true);
      onDone();
      onClose();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={`Upload a certificate for ${host.name}`}
      onClose={onClose}
      wide
      footer={
        <>
          <button className='btn' type='button' onClick={onClose}>
            Cancel
          </button>
          <button className='btn btn-primary' disabled={busy || !chain.trim()} onClick={upload}>
            <Upload /> Upload certificate
          </button>
        </>
      }
    >
      <FormError>{error}</FormError>
      <p className='text-[13px] leading-[1.45] text-muted'>
        <button type='button' className='text-primary hover:underline' onClick={() => downloadCsr(host.name).catch((e) => setError(errMsg(e)))}>
          Download the signing request
        </button>{' '}
        of {host.name}, have your CA sign it and paste the certificate followed by its intermediate certificates (PEM). No private key: it stays on {host.name}. Let's Encrypt leaves a host with an uploaded
        certificate alone.
      </p>
      <PemField label='Certificate chain' placeholder='-----BEGIN CERTIFICATE-----' accept='.pem,.crt,.cer' value={chain} onChange={setChain} />
    </Modal>
  );
}

function CertStatus({ h, acmeOn }: { h: HostCertInfo; acmeOn: boolean }) {
  const a = h.acme;
  if (a?.running) return <span className='text-small text-muted'>Requesting…</span>;
  if (acmeOn && a?.last_error && h.certificate?.source !== 'upload')
    return (
      <span className='text-small text-danger' title={a.last_attempt ? `Last attempt ${when(a.last_attempt)}` : undefined}>
        {sentence(a.last_error)}
      </span>
    );
  if (!h.certificate) {
    if (!h.names.length) return <span className='text-small text-faint'>No names</span>;
    if (acmeOn && a?.waiting) return <span className='text-small text-muted'>{sentence(a.waiting)}</span>;
    return <span className='text-small text-faint'>None, self-signed</span>;
  }
  if (h.serving === h.certificate.fingerprint) return <span className='badge ok'>Serving</span>;
  return <span className='badge warn'>{h.online ? 'Updating' : 'Offline'}</span>;
}

function HostsCard({ info, onDone }: { info: TlsInfo; onDone: () => void }) {
  const admin = useCan('cluster_admin');
  const toast = useToast();
  const [upload, setUpload] = useState<HostCertInfo | null>(null);
  const [removing, setRemoving] = useState<HostCertInfo | null>(null);
  const act = async (fn: () => Promise<unknown>, msg: string) => {
    try {
      await fn();
      toast(msg);
      onDone();
    } catch (e) {
      toast(errMsg(e), true);
    }
  };
  return (
    <Card title='Certificates' sub='Every host has its own key, made on the host. Only certificates and signing requests travel through the cluster.'>
      <div className='overflow-x-auto'>
        <table className='tbl'>
          <thead>
            <tr>
              <th>Host</th>
              <th>Names</th>
              <th>Certificate</th>
              <th>Status</th>
              {admin && (
                <th>
                  <span className='sr-only'>Actions</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {info.certificates.map((h) => (
              <tr key={h.name}>
                <td>
                  <b>{h.name}</b> <span className='text-faint'>{h.role}</span>
                </td>
                <td className='min-w-45 font-mono text-small wrap-anywhere'>{h.names.length ? h.names.join(', ') : <span className='text-faint'>-</span>}</td>
                <td className='text-small'>
                  {h.certificate ? (
                    <div className='flex flex-col gap-0.5'>
                      <span>
                        {h.certificate.source === 'acme' ? "Let's Encrypt" : 'Uploaded'} {timeLeft(h.certificate)}
                      </span>
                      <span className='text-faint'>
                        {h.certificate.issuer || '-'}, valid for {lifetime(h.certificate)} days, until {day(h.certificate.not_after)}
                      </span>
                    </div>
                  ) : (
                    <span className='text-faint'>-</span>
                  )}
                </td>
                <td>
                  <CertStatus h={h} acmeOn={info.acme.enabled} />
                </td>
                {admin && (
                  <td className='text-right whitespace-nowrap'>
                    {info.acme.enabled && h.certificate?.source !== 'upload' && (
                      <button
                        className='btn btn-ghost btn-sm btn-icon'
                        aria-label={`Renew ${h.name}`}
                        title="Request a new certificate from Let's Encrypt"
                        disabled={h.acme?.running}
                        onClick={() => act(() => api.post(`/api/tls/acme/renew?host=${encodeURIComponent(h.name)}`), `Requesting a certificate for ${h.name}`)}
                      >
                        <RefreshCw />
                      </button>
                    )}
                    <button
                      className='btn btn-ghost btn-sm btn-icon'
                      aria-label={`Download the signing request of ${h.name}`}
                      title='Download the signing request (CSR)'
                      disabled={!h.csr}
                      onClick={() => downloadCsr(h.name).catch((e) => toast(errMsg(e), true))}
                    >
                      <Download />
                    </button>
                    <button
                      className='btn btn-ghost btn-sm btn-icon'
                      aria-label={`Upload a certificate for ${h.name}`}
                      title='Upload a certificate signed by your CA'
                      disabled={!h.csr}
                      onClick={() => setUpload(h)}
                    >
                      <Upload />
                    </button>
                    {h.certificate && (
                      <button className='btn btn-ghost btn-sm btn-icon' aria-label={`Remove the certificate of ${h.name}`} title='Remove the certificate' onClick={() => setRemoving(h)}>
                        <Trash />
                      </button>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className='px-5 py-4 text-[13px] leading-[1.45] text-muted'>
        Removing a node from the cluster makes its key worthless: its Let's Encrypt certificate is revoked. An uploaded certificate has to be revoked at the CA that signed it.
      </p>
      {upload && <UploadModal host={upload} onClose={() => setUpload(null)} onDone={onDone} />}
      {removing && (
        <Confirm
          title={`Remove the certificate of ${removing.name}?`}
          confirmLabel='Remove'
          onClose={() => setRemoving(null)}
          onConfirm={() => act(() => api.del(`/api/tls/hosts/${encodeURIComponent(removing.name)}/certificate`), `Certificate for ${removing.name} removed`)}
        >
          {removing.name} goes back to its self-signed certificate{info.acme.enabled && removing.names.length ? " until Let's Encrypt has issued a new one" : ''}.
        </Confirm>
      )}
    </Card>
  );
}

function NamesCard({ info, onDone }: { info: TlsInfo; onDone: () => void }) {
  const admin = useCan('cluster_admin');
  const toast = useToast();
  const [shared, setShared] = useState(info.names.shared.join('\n'));
  const [own, setOwn] = useState<Record<string, string>>(Object.fromEntries(info.certificates.map((h) => [h.name, h.own_names.join('\n')])));
  const [busy, setBusy] = useState(false);
  const same = (a: string[], b: string[]) => a.join('\n').toLowerCase() === b.join('\n').toLowerCase();
  const dirty = !same(lines(shared), info.names.shared) || info.certificates.some((h) => !same(lines(own[h.name] ?? ''), h.own_names));
  const save = async () => {
    setBusy(true);
    try {
      const hosts = Object.fromEntries(Object.entries(own).map(([h, v]) => [h, lines(v)]));
      await api.put('/api/tls/names', { shared: lines(shared), hosts });
      toast('Names saved. The hosts make new signing requests for them.');
      onDone();
    } catch (e) {
      toast(errMsg(e), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card
      title='Names'
      sub='What the certificates are valid for. One per line, a wildcard like *.example.com is allowed.'
      actions={
        admin && (
          <button className='btn btn-primary' disabled={!dirty || busy} onClick={save}>
            Save
          </button>
        )
      }
    >
      <div className='grid grid-cols-2 gap-4 px-5 py-4.5 max-[1000px]:grid-cols-1'>
        <Field label='On every host' hint='One name for clients that resolves to all hosts, e.g. dns.example.com.'>
          <textarea className='input font-mono' rows={3} disabled={!admin} placeholder='dns.example.com' value={shared} onChange={(e) => setShared(e.target.value)} />
        </Field>
        {info.certificates.map((h) => (
          <Field key={h.name} label={`Only on ${h.name}`} hint={h.role === 'controller' ? 'e.g. the name you open the web interface with.' : undefined}>
            <textarea className='input font-mono' rows={2} disabled={!admin} placeholder={`${h.name}.example.com`} value={own[h.name] ?? ''} onChange={(e) => setOwn({ ...own, [h.name]: e.target.value })} />
          </Field>
        ))}
      </div>
    </Card>
  );
}

function LetsEncrypt({ info, onDone }: { info: TlsInfo; onDone: () => void }) {
  const a = info.acme;
  const admin = useCan('cluster_admin');
  const toast = useToast();
  const [email, setEmail] = useState(a.email);
  const [token, setToken] = useState('');
  const [staging, setStaging] = useState(a.staging);
  const [shortLived, setShortLived] = useState(a.short_lived);
  const [busy, setBusy] = useState(false);
  const running = Object.values(a.hosts).some((s) => s.running);

  const save = async () => {
    setBusy(true);
    try {
      await api.put('/api/tls/acme', { email, staging, short_lived: shortLived, cloudflare_token: token || null });
      setToken('');
      toast("Let's Encrypt settings saved, requesting the certificates. This takes up to a few minutes per host.");
      onDone();
    } catch (e) {
      toast(errMsg(e), true);
    } finally {
      setBusy(false);
    }
  };
  const act = async (fn: () => Promise<unknown>, msg: string) => {
    try {
      await fn();
      toast(msg);
      onDone();
    } catch (e) {
      toast(errMsg(e), true);
    }
  };

  return (
    <Card title="Let's Encrypt" sub={a.enabled ? 'On: requests and renews the certificate of every host.' : 'Off. Once on, it requests and renews the certificate of every host.'}>
      <div className='flex flex-col gap-4 px-5 py-4.5'>
        <p className='text-[13px] leading-[1.45] text-muted'>
          Each host sends a signing request for its names, the controller proves that you own them with a temporary TXT record created through the Cloudflare API and gets the certificate. Nothing has to be
          reachable from the internet, and no host's key ever leaves it.
        </p>
        <div className='grid grid-cols-2 gap-4 max-[1000px]:grid-cols-1'>
          <Field
            label='Cloudflare API token'
            hint={
              <>
                Needs <b>Zone → DNS → Edit</b> and <b>Zone → Zone → Read</b> for the domain. Stored on the controller only.
              </>
            }
          >
            <input
              className='input'
              type='password'
              autoComplete='off'
              disabled={!admin}
              placeholder={a.token_set ? 'Saved. Leave empty to keep it.' : ''}
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
          </Field>
          <Field label='Email (optional)' hint="Let's Encrypt writes here about problems with your account.">
            <input className='input' type='email' disabled={!admin} value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
        </div>
        <Toggle checked={shortLived} disabled={!admin} onChange={setShortLived} label="Short-lived certificates (about 6 days, renewed every few days): a removed host's certificate dies by itself" />
        <Toggle checked={staging} disabled={!admin} onChange={setStaging} label="Use the Let's Encrypt test server (its certificates are not trusted)" />
        {a.enabled && a.short_lived && info.certificates.some((h) => h.certificate?.source === 'acme' && lifetime(h.certificate) > 10) && (
          <Notice warn>
            Some hosts have certificates valid for {Math.max(...info.certificates.filter((h) => h.certificate?.source === 'acme').map((h) => lifetime(h.certificate!)))} days, not short-lived ones: they were
            issued before short-lived certificates were turned on, or the server doesn't offer them. They're renewed when a third of their lifetime is left, and a removed host's certificate stays valid until it
            is revoked.
          </Notice>
        )}
        {a.revocations.some((r) => !r.gave_up) && (
          <Notice warn>
            Waiting to revoke{' '}
            {a.revocations
              .filter((r) => !r.gave_up)
              .map((r) => `the certificate of ${r.host}`)
              .join(', ')}
            {a.revocations.some((r) => !r.gave_up && r.last_error) && `: ${a.revocations.find((r) => !r.gave_up && r.last_error)?.last_error}`}. Tried again after a minute, then with longer pauses up to 6
            hours.
          </Notice>
        )}
        {a.revocations
          .filter((r) => r.gave_up)
          .map((r) => (
            <Notice key={r.fingerprint} warn>
              Let's Encrypt refused to revoke the certificate of {r.host} (SHA-256 {r.fingerprint.slice(0, 16)}…): {r.last_error}. It stays valid until it expires.
            </Notice>
          ))}
        {admin && (
          <div className='flex flex-wrap items-center gap-2'>
            <button className='btn btn-primary' disabled={busy} onClick={save}>
              {a.enabled ? 'Save and request again' : 'Save and request certificates'}
            </button>
            {a.enabled && (
              <>
                <button className='btn' disabled={running} onClick={() => act(() => api.post('/api/tls/acme/renew'), 'Requesting new certificates')}>
                  <RefreshCw /> Renew all now
                </button>
                <button className='btn' onClick={() => act(() => api.del('/api/tls/acme'), 'Automatic renewal turned off')}>
                  Turn off renewal
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </Card>
  );
}

function WebCard({ info, onDone }: { info: TlsInfo; onDone: () => void }) {
  const admin = useCan('cluster_admin');
  const toast = useToast();
  const [enabled, setEnabled] = useState(info.web.enabled);
  const [url, setUrl] = useState(info.web.url);
  const [busy, setBusy] = useState(false);
  const dirty = enabled !== info.web.enabled || url.trim() !== info.web.url;
  const controller = info.certificates.find((h) => h.role === 'controller');
  const name = controller?.names.find((n) => !n.startsWith('*.'));
  const example = `https://${name ?? 'dns.example.com'}${location.port ? `:${location.port}` : ''}`;
  const save = async () => {
    setBusy(true);
    try {
      await api.put('/api/tls/web', { enabled, url: url.trim() });
      toast(enabled ? 'The web port serves the host certificates now' : 'The web port serves the self-signed certificates again');
      onDone();
    } catch (e) {
      toast(errMsg(e), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card
      title='Web interface'
      sub='Which certificate browsers see on the web port of each host.'
      actions={
        admin && (
          <button className='btn btn-primary' disabled={!dirty || busy} onClick={save}>
            Save
          </button>
        )
      }
    >
      <div className='flex flex-col gap-4 px-5 py-4.5'>
        <Toggle checked={enabled} disabled={!admin} onChange={setEnabled} label="Use each host's certificate for the web interface and the redirect page of nodes" />
        {info.web.controller_file && (
          <Notice>
            The controller has its own certificate file (<code>WARREN_TLS_CERT</code>), which it keeps using instead.
          </Notice>
        )}
        <Field
          label='Controller address for browsers (optional)'
          hint='Nodes send browsers to this address instead of the one they joined with, so the certificate matches. How nodes connect to the controller does not change.'
        >
          <input className='input max-w-130 font-mono' disabled={!admin} placeholder={example} value={url} onChange={(e) => setUrl(e.target.value)} />
        </Field>
        <p className='text-[13px] leading-[1.45] text-muted'>
          A certificate is only valid for its names. Open the interface by name, e.g. <span className='font-mono break-all'>{example}</span>, not by IP address. The name has to be on the controller's
          certificate and resolve to the controller.
        </p>
      </div>
    </Card>
  );
}

export default function TlsPage() {
  const { data, error, reload } = useLoad(() => api.get<TlsInfo>('/api/tls'), [], 5000);
  const admin = useCan('cluster_admin');
  const toast = useToast();
  const [droppingLegacy, setDroppingLegacy] = useState(false);
  if (!data) return <LoadState error={error} retry={reload} what='the TLS settings' />;
  const dotHosts = data.hosts.filter((h) => h.effective.dot);
  const certOf = (name: string) => data.certificates.find((c) => c.name === name)?.certificate ?? null;
  const shared = data.names.shared.find((n) => !n.startsWith('*.'));

  return (
    <div className='mx-auto flex w-full max-w-310 flex-col gap-5'>
      <PageHead title='TLS certificates' sub='Every host has its own key and certificate. DNS over TLS (port 853) uses it, and the web interface can too.' />
      <ReadOnlyNotice />

      {data.legacy && (
        <Card
          title='Moving to one certificate per host'
          actions={
            admin && (
              <button className='btn btn-danger' onClick={() => setDroppingLegacy(true)}>
                <Trash /> Delete it now
              </button>
            )
          }
          sub={
            <>
              Hosts keep serving the old shared certificate for <span className='font-mono'>{data.legacy.names.join(', ')}</span> (until {day(data.legacy.not_after)}) until they have their own. Once every
              online host serves its own, the controller {data.legacy.source === 'acme' ? 'revokes the old one and ' : ''}deletes it, and so do the nodes. Removing a node ends it right away, since that node has
              its key.
              {data.legacy.source !== 'acme' && ' It came from your own CA: revoke it there when it is gone.'}
            </>
          }
        />
      )}

      <Card
        title='DNS over TLS'
        sub='Hosts that answer DNS over TLS and the certificate they serve.'
        actions={
          <Link className='btn' to='/nodes#protocols'>
            Choose hosts
          </Link>
        }
      >
        {shared && dotHosts.length > 0 && (
          <p className='px-5 py-4 text-[13px] leading-[1.45] text-muted'>
            Point clients at <span className='font-mono'>{shared}</span> (Android: Settings → Network → Private DNS). That name has to resolve to the hosts below, e.g. with A records in a local zone.
          </p>
        )}
        {dotHosts.length === 0 && (
          <p className='px-5 py-4 text-[13px] text-muted'>
            No host serves DNS over TLS yet. Turn it on under <Link to='/nodes#protocols'>Nodes → Protocols &amp; web port</Link>.
          </p>
        )}
        {dotHosts.length > 0 && (
          <div className='overflow-x-auto'>
            <table className='tbl'>
              <thead>
                <tr>
                  <th>Host</th>
                  <th>Listening on</th>
                  <th>Certificate</th>
                </tr>
              </thead>
              <tbody>
                {dotHosts.map((n) => {
                  const own = certOf(n.name);
                  return (
                    <tr key={n.name}>
                      <td>
                        <b>{n.name}</b> <span className='text-faint'>{n.role}</span>
                      </td>
                      <td className='font-mono text-small'>
                        {!n.dot ? (
                          <span className='text-faint'>Needs an update</span>
                        ) : n.dot.error ? (
                          <span className='text-danger'>{sentence(n.dot.error)}</span>
                        ) : n.dot.listening.length ? (
                          n.dot.listening.join(', ')
                        ) : (
                          <span className='text-faint'>Starting…</span>
                        )}
                      </td>
                      <td>
                        {!n.dot ? (
                          <span className='text-faint'>-</span>
                        ) : !n.dot.fingerprint ? (
                          <span className='badge warn'>Self-signed</span>
                        ) : n.dot.fingerprint === own?.fingerprint ? (
                          <span className='badge ok'>Own</span>
                        ) : n.dot.fingerprint === data.legacy?.fingerprint ? (
                          <span className='badge warn'>Old shared</span>
                        ) : (
                          <span className='badge warn'>Updating</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <HostsCard info={data} onDone={reload} />
      <NamesCard key={JSON.stringify([data.names, data.certificates.map((c) => c.name)])} info={data} onDone={reload} />
      <LetsEncrypt key={JSON.stringify([data.acme.email, data.acme.staging, data.acme.short_lived, data.acme.enabled])} info={data} onDone={reload} />
      <WebCard key={JSON.stringify(data.web)} info={data} onDone={reload} />

      {droppingLegacy && (
        <Confirm
          title='Delete the old shared certificate?'
          confirmLabel='Delete'
          onClose={() => setDroppingLegacy(false)}
          onConfirm={async () => {
            try {
              await api.del('/api/tls/legacy');
              toast('Old shared certificate deleted');
              reload();
            } catch (e) {
              toast(errMsg(e), true);
            }
          }}
        >
          Hosts without their own certificate go back to their self-signed one right away.{data.legacy?.source === 'acme' ? ' The certificate is revoked.' : ''}
        </Confirm>
      )}
    </div>
  );
}
