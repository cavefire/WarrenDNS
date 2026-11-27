import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Badge, Button, Table } from '@cloudflare/kumo';
import { GlobeHemisphereWestIcon } from '@phosphor-icons/react';
import { api, can, MIN_PASSWORD, ZONE_LEVELS, type AuthConfig, type Permission, type ZoneLevel } from '../api';
import { Card, Dash, Empty, Field, FormError, LoadState, Notice, Page, PermissionBadges, ZoneLevelBadge, errMsg, useLoad, useSession, useToast } from '../components/ui';

interface AccountInfo {
  name: string;
  via: string;
  created_at: string | null;
  permissions: Permission[];
  groups: { id: string; name: string; description: string; zones: { id: string; name: string; level: ZoneLevel }[] }[];
  sso_groups: string[];
  can_change_password: boolean;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className='text-kumo-subtle'>{label}</dt>
      <dd className='m-0 min-w-0 wrap-break-word'>{children}</dd>
    </>
  );
}

function Profile({ a, provider }: { a: AccountInfo; provider: string }) {
  const via = a.via === 'oidc' ? `Single sign-on${provider ? ` (${provider})` : ''}` : a.via === 'token' ? 'API token' : 'Password';
  return (
    <Card title='Profile'>
      <dl className='m-0 grid grid-cols-[160px_1fr] items-baseline gap-x-4 gap-y-3 max-sm:grid-cols-1 max-sm:gap-y-1'>
        <Row label='Username'>
          <span className='font-medium'>{a.name}</span>
        </Row>
        <Row label='Signs in with'>{via}</Row>
        {a.via === 'local' && <Row label='Member since'>{a.created_at ? new Date(a.created_at).toLocaleDateString() : <Dash />}</Row>}
        <Row label='Permissions'>
          <PermissionBadges permissions={a.permissions} />
        </Row>
        <Row label='Groups'>{a.groups.length ? a.groups.map((g) => g.name).join(', ') : <Dash />}</Row>
        {a.via === 'oidc' && (
          <Row label='Provider groups'>
            {a.sso_groups.length ? (
              <span className='flex flex-wrap gap-1'>
                {a.sso_groups.map((g) => (
                  <Badge key={g} variant='secondary'>
                    {g}
                  </Badge>
                ))}
              </span>
            ) : (
              <Dash />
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
  if (all && rows.length === 0) return <Card title='Zone access' sub={all} />;
  return (
    <Card title='Zone access' flush sub={all ? `${all} Your groups add:` : 'The zones your groups share with you.'}>
      {rows.length === 0 ? (
        <Empty icon={<GlobeHemisphereWestIcon />} title='No shared zones yet'>
          <p>Ask a user admin to add you to a group that shares zones.</p>
        </Empty>
      ) : (
        <div className='overflow-x-auto border-t border-kumo-fill'>
          <Table>
            <Table.Header>
              <Table.Row>
                <Table.Head>Zone</Table.Head>
                <Table.Head>Access</Table.Head>
                <Table.Head>From</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {rows.map((z) => (
                <Table.Row key={z.id}>
                  <Table.Cell>
                    <Link to={`/zones/${z.id}`} className='font-medium'>
                      {z.name}
                    </Link>
                  </Table.Cell>
                  <Table.Cell>
                    <ZoneLevelBadge level={z.level} />
                  </Table.Cell>
                  <Table.Cell className='text-kumo-subtle'>{z.from.join(', ')}</Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table>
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
  const formId = useId();
  const tooShort = next && next.length < MIN_PASSWORD ? `Use at least ${MIN_PASSWORD} characters.` : undefined;
  const mismatch = again && (!next.startsWith(again) || again.length >= next.length) && again !== next ? 'The new passwords do not match.' : undefined;
  const ok = !!current && !!next && !tooShort && again === next;

  if (!a.can_change_password) {
    return (
      <Card title='Password'>
        <Notice>
          {a.via === 'oidc'
            ? `You sign in with ${provider || 'single sign-on'}. Change your password there.`
            : a.via === 'token'
              ? 'API tokens have no password.'
              : "Password sign-in is turned off, so passwords can't be changed. A user admin can turn it back on under Users & groups."}
        </Notice>
      </Card>
    );
  }

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (!ok || busy) return;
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
    <Card
      title='Password'
      sub='Changing it signs you out everywhere else.'
      footer={
        <Button variant='primary' type='submit' form={formId} loading={busy} disabled={!ok}>
          Change password
        </Button>
      }
    >
      <form id={formId} className='flex flex-col gap-4' onSubmit={save}>
        <FormError>{error}</FormError>
        <div className='grid grid-cols-2 gap-4 *:col-start-1 max-sm:grid-cols-1'>
          <Field label='Current password'>
            <input className='input' type='password' autoComplete='current-password' value={current} onChange={(e) => setCurrent(e.target.value)} />
          </Field>
          <Field label='New password' error={tooShort} hint={`At least ${MIN_PASSWORD} characters.`}>
            <input className='input' type='password' autoComplete='new-password' value={next} onChange={(e) => setNext(e.target.value)} />
          </Field>
          <Field label='Repeat the new password' error={mismatch}>
            <input className='input' type='password' autoComplete='new-password' value={again} onChange={(e) => setAgain(e.target.value)} />
          </Field>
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
    <Page title='Your account' sub='Who you are signed in as, what you may do, and your password.' docs='users-and-access'>
      {!account.data ? (
        <LoadState error={account.error} retry={account.reload} what='your account' />
      ) : (
        <>
          <Profile a={account.data} provider={provider} />
          <ZoneAccess a={account.data} />
          <PasswordCard a={account.data} provider={provider} />
        </>
      )}
    </Page>
  );
}
