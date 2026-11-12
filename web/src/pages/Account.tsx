import { useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Globe } from 'lucide-react';
import { api, can, MIN_PASSWORD, ZONE_LEVELS, type AuthConfig, type Permission, type ZoneLevel } from '../api';
import { Card, Empty, Field, FormError, LoadState, Notice, PageHead, PermissionBadges, ZoneLevelBadge, errMsg, useLoad, useSession, useToast } from '../components/ui';

interface AccountInfo {
  name: string;
  via: string;
  created_at: string | null;
  permissions: Permission[];
  groups: { id: string; name: string; description: string; zones: { id: string; name: string; level: ZoneLevel }[] }[];
  // groups the identity provider sent at sign-in
  sso_groups: string[];
  can_change_password: boolean;
}

const none = <span className='text-faint'>-</span>;

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className='text-small text-muted'>{label}</dt>
      <dd className='m-0 min-w-0 wrap-break-word'>{children}</dd>
    </>
  );
}

function Profile({ a, provider }: { a: AccountInfo; provider: string }) {
  const via = a.via === 'oidc' ? `Single sign-on${provider ? ` (${provider})` : ''}` : a.via === 'token' ? 'API token' : 'Password';
  return (
    <Card title='Profile'>
      <dl className='m-0 grid grid-cols-[160px_1fr] items-baseline gap-x-4 gap-y-3 px-5 py-4.5 max-sm:grid-cols-1 max-sm:gap-y-1'>
        <Row label='Username'>
          <b>{a.name}</b>
        </Row>
        <Row label='Signs in with'>{via}</Row>
        {a.via === 'local' && <Row label='Member since'>{a.created_at ? new Date(a.created_at).toLocaleDateString() : none}</Row>}
        <Row label='Permissions'>
          <PermissionBadges permissions={a.permissions} />
        </Row>
        <Row label='Groups'>{a.groups.length ? a.groups.map((g) => g.name).join(', ') : none}</Row>
        {a.via === 'oidc' && (
          <Row label='Provider groups'>
            {a.sso_groups.length ? (
              <span className='flex flex-wrap gap-1'>
                {a.sso_groups.map((g) => (
                  <span key={g} className='badge'>
                    {g}
                  </span>
                ))}
              </span>
            ) : (
              none
            )}
          </Row>
        )}
      </dl>
    </Card>
  );
}

function ZoneAccess({ a }: { a: AccountInfo }) {
  const { me } = useSession();
  const rank = (l: ZoneLevel) => ZONE_LEVELS.findIndex((x) => x.id === l);
  // one row per zone, with the highest level and every group that shares it
  const zones = new Map<string, { id: string; name: string; level: ZoneLevel; from: string[] }>();
  for (const g of a.groups)
    for (const z of g.zones) {
      const cur = zones.get(z.id);
      if (!cur) zones.set(z.id, { ...z, from: [g.name] });
      else {
        cur.from.push(g.name);
        if (rank(z.level) > rank(cur.level)) cur.level = z.level;
      }
    }
  const rows = [...zones.values()].sort((x, y) => x.name.localeCompare(y.name));
  const all = can(me, 'zone_admin') ? 'Zone admin gives you Manage access to every zone.' : can(me, 'cluster_viewer') ? 'Cluster viewer lets you view every zone.' : null;
  // with access to every zone, an empty list would only be noise
  if (all && rows.length === 0) return <Card title='Zone access' sub={all} />;
  return (
    <Card title='Zone access' sub={all ? `${all} Your groups add:` : 'The zones your groups share with you.'}>
      {rows.length === 0 ? (
        <Empty icon={<Globe />} title='No zones yet'>
          <p>A user admin can add you to a group that shares zones.</p>
        </Empty>
      ) : (
        <div className='overflow-x-auto'>
          <table className='tbl'>
            <thead>
              <tr>
                <th>Zone</th>
                <th>Access</th>
                <th>From</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((z) => (
                <tr key={z.id} className='hover:bg-[#fafbfc]'>
                  <td>
                    <Link to={`/zones/${z.id}`} className='font-semibold'>
                      {z.name}
                    </Link>
                  </td>
                  <td>
                    <ZoneLevelBadge level={z.level} />
                  </td>
                  <td className='text-small text-muted'>{z.from.join(', ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function PasswordCard({ a, provider }: { a: AccountInfo; provider: string }) {
  const toast = useToast();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (!a.can_change_password) {
    return (
      <Card title='Password'>
        <div className='px-5 py-4.5'>
          <Notice>
            {a.via === 'oidc'
              ? `You sign in with ${provider || 'single sign-on'}. Change your password there.`
              : a.via === 'token'
                ? 'API tokens have no password.'
                : 'Password sign-in is turned off, so passwords can’t be changed. A user admin can turn it back on under Users & groups.'}
          </Notice>
        </div>
      </Card>
    );
  }

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (next !== again) return setError('The new passwords don’t match.');
    setBusy(true);
    try {
      await api.put('/api/auth/password', { current_password: current, new_password: next });
      setCurrent('');
      setNext('');
      setAgain('');
      toast('Password changed. Other browsers are signed out.');
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title='Password' sub='Changing it signs you out everywhere else.'>
      <form className='flex flex-col gap-4 px-5 py-4.5' onSubmit={save}>
        <FormError>{error}</FormError>
        <div className='grid max-w-130 grid-cols-1 gap-4'>
          <Field label='Current password'>
            <input className='input' type='password' autoComplete='current-password' value={current} onChange={(e) => setCurrent(e.target.value)} />
          </Field>
          <Field label='New password' hint={`At least ${MIN_PASSWORD} characters.`}>
            <input className='input' type='password' autoComplete='new-password' value={next} onChange={(e) => setNext(e.target.value)} />
          </Field>
          <Field label='New password again'>
            <input className='input' type='password' autoComplete='new-password' value={again} onChange={(e) => setAgain(e.target.value)} />
          </Field>
        </div>
        <div>
          <button className='btn btn-primary' type='submit' disabled={busy || !current || !next || !again}>
            {busy ? 'Changing…' : 'Change password'}
          </button>
        </div>
      </form>
    </Card>
  );
}

export default function Account() {
  const account = useLoad(() => api.get<AccountInfo>('/api/auth/account'));
  const config = useLoad(() => api.get<AuthConfig>('/api/auth/config'));
  const provider = config.data?.provider_name ?? '';
  return (
    <div className='mx-auto flex w-full max-w-310 flex-col gap-5'>
      <PageHead title='Your account' sub='Who you are signed in as, what you may do, and your password.' />
      {!account.data ? (
        <LoadState error={account.error} retry={account.reload} what='your account' />
      ) : (
        <>
          <Profile a={account.data} provider={provider} />
          <ZoneAccess a={account.data} />
          <PasswordCard a={account.data} provider={provider} />
        </>
      )}
    </div>
  );
}
