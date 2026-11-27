import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { Badge, Button, DropdownMenu, Select, Table } from '@cloudflare/kumo';
import { CopyIcon, KeyIcon, PlusIcon, SignInIcon, TrashIcon, UserIcon, UsersIcon, XIcon } from '@phosphor-icons/react';
import { api, MIN_PASSWORD, PERMISSIONS, timeAgo, ZONE_LEVELS, zoneLevelLabel, type ApiTokenInfo, type Group, type OidcInfo, type Permission, type UserInfo, type ZoneLevel } from '../api';
import { RowMenu } from '../components/Crud';
import { Card, CheckList, Confirm, Dash, PermissionBadges, Empty, Field, FormError, LoadState, Modal, Notice, Page, SaveFooter, Toggle, errMsg, useLoad, useSession, useToast } from '../components/ui';

type ZoneChoice = { id: string; name: string };

function PermissionChecks({ value, onChange, disabled, hint }: { value: Permission[]; onChange: (v: Permission[]) => void; disabled?: boolean; hint?: string }) {
  return (
    <CheckList
      label='Permissions'
      options={PERMISSIONS}
      value={value}
      disabled={disabled}
      hint={hint}
      implied={value.includes('cluster_admin') ? ['cluster_viewer'] : []}
      onChange={(v) => onChange(v as Permission[])}
    />
  );
}

function GroupChecks({ groups, value, onChange }: { groups: Group[]; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <CheckList
      label='Groups'
      options={groups.map((g) => ({ id: g.id, label: g.name, hint: g.description || zoneSummary(g) }))}
      value={value}
      onChange={onChange}
      empty='No groups yet. Groups share zones with their members.'
    />
  );
}

function zoneSummary(g: Group) {
  const n = Object.keys(g.zones).length;
  return n ? `${n} ${n === 1 ? 'zone' : 'zones'}` : 'No zones';
}

function GroupNames({ ids, groups }: { ids: string[]; groups: Group[] }) {
  const names = ids.map((id) => groups.find((g) => g.id === id)?.name).filter(Boolean);
  if (!names.length) return <Dash />;
  return <span className='text-sm'>{names.join(', ')}</span>;
}

const date = (s: string | null | undefined) => (s ? new Date(s).toLocaleDateString() : <Dash />);

function MobileList({ children }: { children: ReactNode }) {
  return <div className='flex flex-col gap-2 border-t border-kumo-fill p-2 md:hidden'>{children}</div>;
}

function MobileItem({ title, menu, rows }: { title: ReactNode; menu?: ReactNode; rows: [string, ReactNode][] }) {
  return (
    <article className='flex flex-col gap-2 rounded-lg bg-kumo-base p-3 ring ring-kumo-line'>
      <div className='flex min-h-7 items-center gap-2'>
        <span className='flex min-w-0 flex-1 items-center gap-2 font-medium'>{title}</span>
        {menu}
      </div>
      <dl className='grid grid-cols-[96px_1fr] items-baseline gap-x-3 gap-y-1.5 text-sm'>
        {rows.map(([label, value]) => (
          <Fragment key={label}>
            <dt className='text-kumo-subtle'>{label}</dt>
            <dd className='min-w-0 wrap-break-word'>{value}</dd>
          </Fragment>
        ))}
      </dl>
    </article>
  );
}

function UserModal({ user, groups, passwords, onClose, onSaved }: { user: UserInfo | null; groups: Group[]; passwords: boolean; onClose: () => void; onSaved: () => void }) {
  const [username, setUsername] = useState(user?.username ?? '');
  const [password, setPassword] = useState('');
  const [permissions, setPermissions] = useState<Permission[]>(user?.permissions ?? []);
  const [memberOf, setMemberOf] = useState<string[]>(user?.groups ?? []);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const breakGlass = user?.username === 'admin';
  const save = async () => {
    setBusy(true);
    try {
      const body = { permissions, groups: memberOf };
      if (user) await api.put(`/api/users/${encodeURIComponent(user.username)}`, { ...body, password: password || null });
      else await api.post('/api/users', { ...body, username, password });
      toast(user ? `User ${user.username} saved` : `User ${username} added`);
      onSaved();
      onClose();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={user ? `Edit ${user.username}` : 'Add local user'}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant='primary' loading={busy} onClick={save}>
            Save
          </Button>
        </>
      }
    >
      <FormError>{error}</FormError>
      {!user && (
        <Field label='Username'>
          <input className='input' autoFocus value={username} onChange={(e) => setUsername(e.target.value)} />
        </Field>
      )}
      {passwords && (
        <Field label={user ? 'New password (leave empty to keep)' : 'Password'} hint={`At least ${MIN_PASSWORD} characters.`}>
          <input className='input' type='password' autoComplete='new-password' value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
      )}
      <PermissionChecks value={permissions} onChange={setPermissions} disabled={breakGlass} hint={breakGlass ? 'The break-glass account always keeps Cluster admin, User admin and Zone admin.' : undefined} />
      <GroupChecks groups={groups} value={memberOf} onChange={setMemberOf} />
    </Modal>
  );
}

function TokenModal({ token, groups, onClose, onSaved }: { token: ApiTokenInfo | null; groups: Group[]; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(token?.name ?? '');
  const [permissions, setPermissions] = useState<Permission[]>(token?.permissions ?? []);
  const [memberOf, setMemberOf] = useState<string[]>(token?.groups ?? []);
  const [secret, setSecret] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const copyRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (secret) copyRef.current?.focus();
  }, [secret]);
  const save = async () => {
    setBusy(true);
    try {
      if (token) {
        await api.put(`/api/tokens/${token.id}`, { permissions, groups: memberOf });
        toast(`Token ${token.name} saved`);
        onSaved();
        onClose();
      } else {
        const r = await api.post<{ token: string }>('/api/tokens', { name, permissions, groups: memberOf });
        setSecret(r.token);
        onSaved();
      }
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  const nothing = !permissions.length && !memberOf.length;
  return (
    <Modal
      title={token ? `Edit token ${token.name}` : 'Create API token'}
      onClose={onClose}
      footer={
        secret ? (
          <Button variant='primary' onClick={onClose}>
            Done
          </Button>
        ) : (
          <>
            <Button type='button' onClick={onClose}>
              Cancel
            </Button>
            <Button variant='primary' type='submit' form='token-form' disabled={!name.trim()} loading={busy}>
              {token ? 'Save' : 'Create token'}
            </Button>
          </>
        )
      }
    >
      <FormError>{error}</FormError>
      {secret ? (
        <>
          <Notice warn>Copy the token now. It is stored only as a hash and cannot be shown again.</Notice>
          <div className='flex flex-wrap items-center gap-2'>
            <code className='min-w-0 flex-1 rounded-lg bg-kumo-recessed p-2.5 font-mono text-sm wrap-anywhere ring ring-kumo-line'>{secret}</code>
            <Button ref={copyRef} icon={<CopyIcon />} aria-label='Copy token' onClick={() => navigator.clipboard.writeText(secret).then(() => toast('Token copied'))}>
              Copy
            </Button>
          </div>
          <p className='text-sm text-kumo-subtle'>
            Use it as <code>Authorization: Bearer {secret.slice(0, 10)}…</code> with the REST API under <code>/api/</code>.
          </p>
        </>
      ) : (
        <form
          id='token-form'
          className='flex flex-col gap-4'
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) save();
          }}
        >
          {!token && (
            <Field label='Name' hint='Where the token is used, e.g. ansible or terraform.'>
              <input className='input' autoFocus value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
          )}
          <PermissionChecks value={permissions} onChange={setPermissions} />
          <GroupChecks groups={groups} value={memberOf} onChange={setMemberOf} />
          {nothing && <Notice warn>Without a permission or a group the token can't do anything.</Notice>}
        </form>
      )}
    </Modal>
  );
}

const groupList = (s: string) =>
  s
    .split(/[,\n]/)
    .map((g) => g.trim())
    .filter(Boolean);

function GroupModal({
  group,
  zones,
  users,
  tokens,
  sso,
  onClose,
  onSaved,
}: {
  group: Group | null;
  zones: ZoneChoice[];
  users: UserInfo[];
  tokens: ApiTokenInfo[];
  sso: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(group?.name ?? '');
  const [description, setDescription] = useState(group?.description ?? '');
  const [ssoGroups, setSsoGroups] = useState((group?.sso_groups ?? []).join(', '));
  const [grants, setGrants] = useState<[string, ZoneLevel][]>(Object.entries(group?.zones ?? {}));
  const [members, setMembers] = useState<string[]>(group?.users ?? []);
  const [tokenMembers, setTokenMembers] = useState<string[]>(group?.tokens ?? []);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const zoneName = (id: string) => zones.find((z) => z.id === id)?.name ?? id;
  const free = zones.filter((z) => !grants.some(([id]) => id === z.id));

  const save = async () => {
    setBusy(true);
    try {
      const body = { name, description, sso_groups: groupList(ssoGroups), zones: Object.fromEntries(grants), users: members, tokens: tokenMembers };
      if (group) await api.put(`/api/groups/${group.id}`, body);
      else await api.post('/api/groups', body);
      toast(group ? `Group ${name} saved` : `Group ${name} added`);
      onSaved();
      onClose();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      wide
      title={group ? `Edit ${group.name}` : 'Add group'}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant='primary' disabled={!name.trim()} loading={busy} onClick={save}>
            Save
          </Button>
        </>
      }
    >
      <FormError>{error}</FormError>
      <div className='grid grid-cols-2 gap-4 max-sm:grid-cols-1'>
        <Field label='Name'>
          <input className='input' autoFocus={!group} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label='Description' optional>
          <input className='input' value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
      </div>

      <fieldset className='flex min-w-0 flex-col gap-2'>
        <legend className='mb-2 text-base font-medium'>Zones</legend>
        {zones.length === 0 ? (
          <p className='rounded-lg border border-dashed border-kumo-line px-3 py-2.5 text-kumo-subtle'>No zones in the cluster yet. Add a zone under Zones first.</p>
        ) : (
          <div className='overflow-hidden rounded-lg bg-kumo-base ring ring-kumo-line *:border-b *:border-kumo-fill *:last:border-b-0'>
            {grants.map(([id, level], i) => (
              <div key={id} className='flex items-center gap-2 py-1.5 pr-1.5 pl-3'>
                <span className='min-w-0 flex-1 font-medium wrap-break-word'>{zoneName(id)}</span>
                <Select
                  className='w-32 flex-none'
                  aria-label={`Access to ${zoneName(id)}`}
                  value={level}
                  onValueChange={(v: ZoneLevel | null) => v && setGrants(grants.map((g, j) => (j === i ? [id, v] : g)))}
                  items={ZONE_LEVELS.map((l) => ({ value: l.id, label: l.label }))}
                />
                <Button variant='ghost' size='sm' shape='square' icon={<XIcon />} aria-label={`Remove access to ${zoneName(id)}`} title='Remove' onClick={() => setGrants(grants.filter((_, j) => j !== i))} />
              </div>
            ))}
            {grants.length === 0 && <p className='px-3 py-2.5 text-kumo-subtle'>No zones added yet. Members see only the zones added here.</p>}
            {free.length > 0 && (
              <div className='bg-kumo-elevated px-3 py-2'>
                <Select
                  className='w-72 max-w-full *:data-placeholder:text-kumo-default!'
                  aria-label='Add a zone'
                  placeholder='Add a zone…'
                  value={null as string | null}
                  onValueChange={(v: string | null) => v && setGrants([...grants, [v, 'view']])}
                  items={free.map((z) => ({ value: z.id, label: z.name }))}
                />
              </div>
            )}
          </div>
        )}
        <dl className='grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-sm text-kumo-subtle'>
          {ZONE_LEVELS.map((l) => (
            <Fragment key={l.id}>
              <dt className='font-medium text-kumo-default'>{l.label}</dt>
              <dd>{l.hint}.</dd>
            </Fragment>
          ))}
        </dl>
      </fieldset>

      <div className='grid grid-cols-2 gap-4 max-sm:grid-cols-1'>
        <CheckList label='Local users' options={users.map((u) => ({ id: u.username, label: u.username }))} value={members} onChange={setMembers} empty='No local users yet.' />
        <CheckList
          label='API tokens'
          options={tokens.map((t) => ({ id: t.id, label: tokenLabel(t, tokens).replace(/^token /, '') }))}
          value={tokenMembers}
          onChange={setTokenMembers}
          empty='No API tokens yet.'
        />
      </div>
      <Field
        label='Single sign-on groups'
        hint={sso ? 'Comma-separated groups of the identity provider. Their members are in this group at every sign-in.' : 'Comma-separated. Used once single sign-on is turned on.'}
      >
        <input className='input' value={ssoGroups} placeholder='e.g. dns-web-team' onChange={(e) => setSsoGroups(e.target.value)} />
      </Field>
    </Modal>
  );
}

function SsoCard({ info, onChanged }: { info: OidcInfo; onChanged: () => void }) {
  const { me } = useSession();
  const toast = useToast();
  const [base, setBase] = useState(info);
  const [s, setS] = useState(info);
  const [secret, setSecret] = useState('');
  const asText = (i: OidcInfo) => Object.fromEntries(PERMISSIONS.map((p) => [p.id, (i.permission_groups[p.id] ?? []).join(', ')])) as Record<Permission, string>;
  const [mapped, setMapped] = useState(asText(info));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const redirect = s.redirect_url || info.suggested_redirect_url;
  const set = (p: Partial<OidcInfo>) => setS({ ...s, ...p });
  // Only from an SSO session, proves SSO works
  const canTurnOffLocal = s.enabled && (me.via === 'oidc' || !info.local_login);
  const fields = (i: OidcInfo, m: Record<Permission, string>) =>
    JSON.stringify([
      i.enabled,
      i.provider_name,
      i.issuer,
      i.client_id,
      i.redirect_url || info.suggested_redirect_url,
      i.groups_claim,
      i.everyone_viewer,
      i.local_login,
      PERMISSIONS.map((p) => groupList(m[p.id])),
    ]);
  const dirty = !!secret || fields(s, mapped) !== fields(base, asText(base));
  const urlError = (v: string, what: string, example: string) => {
    if (!v.trim()) return `Enter the ${what}.`;
    try {
      if (!/^https?:$/.test(new URL(v.trim()).protocol)) throw new Error();
    } catch {
      return `Enter a URL like ${example}.`;
    }
    return undefined;
  };
  const issuerError = s.enabled ? urlError(s.issuer, 'issuer URL', 'https://auth.example.com/application/o/warrendns/') : undefined;
  const clientIdError = s.enabled && !s.client_id.trim() ? 'Enter the client ID.' : undefined;
  const redirectError = s.enabled ? urlError(redirect, 'redirect URL', `${location.origin}/api/auth/oidc/callback`) : undefined;
  const invalid = !!(issuerError || clientIdError || redirectError);
  const discard = () => {
    setS(base);
    setSecret('');
    setMapped(asText(base));
    setError('');
  };

  const save = async () => {
    setBusy(true);
    setError('');
    try {
      const saved = await api.put<OidcInfo>('/api/auth/oidc', {
        enabled: s.enabled,
        provider_name: s.provider_name,
        issuer: s.issuer,
        client_id: s.client_id,
        client_secret: secret || null,
        redirect_url: redirect,
        groups_claim: s.groups_claim,
        permission_groups: Object.fromEntries(PERMISSIONS.map((p) => [p.id, groupList(mapped[p.id])])),
        everyone_viewer: s.everyone_viewer,
        local_login: s.local_login,
      });
      setS(saved);
      setBase(saved);
      setSecret('');
      setMapped(asText(saved));
      onChanged();
      toast(saved.enabled ? 'Single sign-on saved' : 'Single sign-on turned off');
    } catch (e) {
      setError(errMsg(e));
      api
        .get<OidcInfo>('/api/auth/oidc')
        .then((cur) => {
          setS((prev) => ({ ...prev, local_login: cur.local_login }));
          setBase(cur);
        })
        .catch(() => {});
      onChanged();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card
      id='sso'
      title='Single sign-on'
      docs='users-and-access'
      sub='Sign in with an OpenID Connect provider such as Authentik, Keycloak or Microsoft Entra ID. Permissions and groups come from the groups in the ID token at every sign-in.'
      footer={<SaveFooter dirty={dirty} invalid={invalid} busy={busy} onSave={save} onDiscard={discard} busyLabel='Checking the provider…' />}
    >
      <FormError>{error}</FormError>
      <Toggle size='base' checked={s.enabled} onChange={(v) => set({ enabled: v, local_login: v ? s.local_login : true })} label='Single sign-on' />
      {s.enabled && (
        <>
          <div className='grid grid-cols-2 gap-4 max-[1000px]:grid-cols-1'>
            <Field label='Issuer URL' error={issuerError} hint='From the provider, e.g. https://auth.example.com/application/o/warrendns/. Its discovery document is read when you save.'>
              <input className='input' value={s.issuer} onChange={(e) => set({ issuer: e.target.value })} />
            </Field>
            <Field label='Name on the sign-in button' hint='Shown as "Sign in with …". Empty: single sign-on.'>
              <input className='input' value={s.provider_name} placeholder='single sign-on' onChange={(e) => set({ provider_name: e.target.value })} />
            </Field>
            <Field label='Client ID' error={clientIdError}>
              <input className='input' autoComplete='off' value={s.client_id} onChange={(e) => set({ client_id: e.target.value })} />
            </Field>
            <Field label='Client secret' hint={info.client_secret_set ? 'Set. Leave empty to keep it.' : 'Not set.'}>
              <input className='input' type='password' autoComplete='new-password' value={secret} placeholder={info.client_secret_set ? 'Saved' : ''} onChange={(e) => setSecret(e.target.value)} />
            </Field>
          </div>
          <Field label='Redirect URL' error={redirectError} hint='Register this URL at the provider. It is the address of this controller in the browser, followed by /api/auth/oidc/callback.'>
            <div className='flex flex-wrap items-center gap-2'>
              <input
                className={`input min-w-0 flex-1 font-mono text-sm ${redirectError ? 'invalid' : ''}`}
                aria-label='Redirect URL'
                aria-invalid={!!redirectError}
                value={redirect}
                onChange={(e) => set({ redirect_url: e.target.value })}
              />
              <Button type='button' icon={<CopyIcon />} aria-label='Copy redirect URL' onClick={() => navigator.clipboard.writeText(redirect).then(() => toast('Redirect URL copied'))}>
                Copy
              </Button>
            </div>
          </Field>
          <Field label='Groups claim' hint='Claim of the ID token with the groups.'>
            <input className='input max-w-80' value={s.groups_claim} onChange={(e) => set({ groups_claim: e.target.value })} />
          </Field>
          <div className='border-t border-kumo-fill pt-4'>
            <h3 className='text-base font-medium'>Permissions from provider groups</h3>
            <p className='mt-1 text-sm text-kumo-subtle'>
              Comma-separated groups of the identity provider. Their members get the permission. Zones are shared through the single sign-on groups of each group above.
            </p>
          </div>
          <div className='grid grid-cols-2 gap-4 max-[1000px]:grid-cols-1'>
            {PERMISSIONS.map((p) => (
              <Field key={p.id} label={p.label} hint={p.hint}>
                <input className='input' value={mapped[p.id]} onChange={(e) => setMapped({ ...mapped, [p.id]: e.target.value })} />
              </Field>
            ))}
          </div>
          <div className='flex flex-col gap-1.5 border-t border-kumo-fill pt-4'>
            <Toggle checked={s.everyone_viewer} onChange={(v) => set({ everyone_viewer: v })} label='Anyone who signs in is a Cluster viewer' />
            <p className='text-sm text-kumo-subtle'>
              {s.everyone_viewer
                ? 'Everyone the provider signs in can see the whole cluster. The groups above add more.'
                : 'Only people who get a permission or a group from their provider groups get in. Everyone else sees "not in an allowed group".'}
            </p>
          </div>
          <div className='flex flex-col gap-1.5'>
            <Toggle checked={s.local_login} disabled={!canTurnOffLocal && s.local_login} onChange={(v) => set({ local_login: v })} label='Password sign-in' />
            <p className='text-sm text-kumo-subtle'>
              {s.local_login
                ? me.via === 'oidc'
                  ? 'Local users, including admin, can sign in with their password. Turn it off to allow single sign-on only.'
                  : 'Local users, including admin, can sign in with their password. To allow single sign-on only, sign in with single sign-on as a user admin first.'
                : 'Off: only single sign-on. Passwords can neither be used nor changed, API tokens keep working.'}
            </p>
          </div>
          {info.local_login_forced && (
            <Notice warn>
              <code>WARREN_LOCAL_LOGIN=on</code> is set on the controller: password sign-in works whatever this switch says. Remove it once single sign-on works again.
            </Notice>
          )}
        </>
      )}
    </Card>
  );
}

type Deleting = { kind: 'user' | 'token' | 'group'; id: string; label: string };

const DELETE_TEXT: Record<Deleting['kind'], { title: (l: string) => string; confirm: string; body: string; path: (id: string) => string; done: (l: string) => string }> = {
  user: { title: (l) => `Delete user ${l}?`, confirm: 'Delete', body: 'The user is signed out everywhere.', path: (id) => `/api/users/${encodeURIComponent(id)}`, done: (l) => `User ${l} deleted` },
  token: { title: (l) => `Revoke token ${l}?`, confirm: 'Revoke', body: 'Scripts using this token stop working immediately.', path: (id) => `/api/tokens/${id}`, done: () => 'Token revoked' },
  group: { title: (l) => `Delete group ${l}?`, confirm: 'Delete', body: 'Its members lose the zones it shares with them right away.', path: (id) => `/api/groups/${id}`, done: (l) => `Group ${l} deleted` },
};

const actionsHead = (
  <Table.Head className='w-14'>
    <span className='sr-only'>Actions</span>
  </Table.Head>
);

function GroupZones({ g, zoneName }: { g: Group; zoneName: (id: string) => string }) {
  const zs = Object.entries(g.zones);
  if (!zs.length) return <Dash />;
  return (
    <span className='flex flex-wrap gap-1'>
      {zs.map(([id, l]) => (
        <Badge key={id} variant='secondary'>
          {zoneName(id)} · {zoneLevelLabel(l)}
        </Badge>
      ))}
    </span>
  );
}

function GroupMembers({ g, tokens }: { g: Group; tokens: ApiTokenInfo[] }) {
  if (g.users.length + g.tokens.length + g.sso_groups.length === 0) return <Dash />;
  const members: { key: string; icon: ReactNode; kind: string; name: string }[] = [
    ...g.users.map((u) => ({ key: `u:${u}`, icon: <UserIcon />, kind: 'User', name: u })),
    ...g.tokens.map((id) => ({ key: `t:${id}`, icon: <KeyIcon />, kind: 'API token', name: tokens.find((t) => t.id === id)?.name ?? id })),
    ...g.sso_groups.map((x) => ({ key: `s:${x}`, icon: <SignInIcon />, kind: 'Single sign-on group', name: x })),
  ];
  return (
    <span className='flex flex-wrap gap-1'>
      {members.map((m) => (
        <Badge key={m.key} variant='outline' icon={m.icon}>
          <span className='sr-only'>{m.kind} </span>
          {m.name}
        </Badge>
      ))}
    </span>
  );
}

// names aren't unique, fall back to created_at
function tokenLabel(t: ApiTokenInfo, all: ApiTokenInfo[]) {
  const same = all.filter((x) => x.name === t.name);
  if (same.length < 2) return `token ${t.name}`;
  const created = t.created_at ? new Date(t.created_at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' }) : '';
  return created && same.filter((x) => x.created_at === t.created_at).length === 1 ? `token ${t.name} created ${created}` : `token ${t.name}, ${same.indexOf(t) + 1} of ${same.length}`;
}

function focusAfterRemoval(menuLabels: string[], fallback: HTMLElement | null) {
  const go = () => {
    const a = document.activeElement;
    if (a instanceof HTMLElement && a !== document.body && a.isConnected) return;
    for (const l of menuLabels) {
      const el = [...document.querySelectorAll<HTMLElement>(`button[aria-label="${CSS.escape(`Actions for ${l}`)}"]`)].find((e) => e.offsetParent !== null);
      if (el) return el.focus();
    }
    fallback?.focus();
  };
  setTimeout(go, 0);
  setTimeout(go, 300);
}

function TokenMenu({ label, onEdit, onRevoke }: { label: string; onEdit: () => void; onRevoke: () => void }) {
  return (
    <RowMenu label={label} onEdit={onEdit}>
      <DropdownMenu.Separator />
      <DropdownMenu.Item icon={<TrashIcon />} variant='danger' onClick={onRevoke}>
        Revoke
      </DropdownMenu.Item>
    </RowMenu>
  );
}

export default function Access() {
  const { me } = useSession();
  const users = useLoad(() => api.get<UserInfo[]>('/api/users'));
  const tokens = useLoad(() => api.get<ApiTokenInfo[]>('/api/tokens'));
  const groups = useLoad(() => api.get<Group[]>('/api/groups'));
  const zones = useLoad(() => api.get<ZoneChoice[]>('/api/groups/zones'));
  const sso = useLoad(() => api.get<OidcInfo>('/api/auth/oidc'));
  const passwords = !sso.data || !sso.data.enabled || sso.data.local_login || sso.data.local_login_forced;
  const [editUser, setEditUser] = useState<UserInfo | null | undefined>(undefined);
  const [editToken, setEditToken] = useState<ApiTokenInfo | null | undefined>(undefined);
  const [editGroup, setEditGroup] = useState<Group | null | undefined>(undefined);
  const [del, setDel] = useState<Deleting | null>(null);
  const toast = useToast();
  const addUserRef = useRef<HTMLButtonElement>(null);
  const addGroupRef = useRef<HTMLButtonElement>(null);
  const addTokenRef = useRef<HTMLButtonElement>(null);
  const allGroups = groups.data ?? [];
  const reloadAll = () => {
    users.reload();
    tokens.reload();
    groups.reload();
  };
  const zoneName = (id: string) => zones.data?.find((z) => z.id === id)?.name ?? id;

  const userMenu = (u: UserInfo) => (
    <RowMenu label={`user ${u.username}`} onEdit={() => setEditUser(u)} onDelete={u.username !== 'admin' ? () => setDel({ kind: 'user', id: u.username, label: u.username }) : undefined} />
  );
  const userName = (u: UserInfo) => (
    <>
      <span className='min-w-0 font-medium wrap-anywhere'>{u.username}</span>
      {u.username === me.name && <Badge variant='secondary'>You</Badge>}
    </>
  );
  const groupMenu = (g: Group) => <RowMenu label={`group ${g.name}`} onEdit={() => setEditGroup(g)} onDelete={() => setDel({ kind: 'group', id: g.id, label: g.name })} />;
  const tokenMenu = (t: ApiTokenInfo) => <TokenMenu label={tokenLabel(t, tokens.data ?? [])} onEdit={() => setEditToken(t)} onRevoke={() => setDel({ kind: 'token', id: t.id, label: t.name })} />;

  return (
    <Page
      title='Users & groups'
      sub='Global permissions sit on users and API tokens. Groups share zones with their members. Single sign-on users get both from their identity provider groups.'
      docs='users-and-access'
    >
      <Card
        id='users'
        title='Local users'
        flush
        sub={
          <>
            The <code>admin</code> account is the break-glass account: it works while password sign-in is on, and its password can be reset with <code>WARREN_ADMIN_PASSWORD</code>.
          </>
        }
        actions={
          passwords && (
            <Button ref={addUserRef} size='sm' variant='primary' icon={<PlusIcon />} onClick={() => setEditUser(null)}>
              Add user
            </Button>
          )
        }
      >
        {!passwords && (
          <div className='px-4 pb-4'>
            <Notice>Password sign-in is turned off under Single sign-on: local users can't sign in and passwords can't be set. Permissions and groups can still be changed.</Notice>
          </div>
        )}
        {!users.data ? (
          <LoadState error={users.error} retry={users.reload} what='the users' />
        ) : (
          <>
            <MobileList>
              {users.data.map((u) => (
                <MobileItem
                  key={u.username}
                  title={userName(u)}
                  menu={userMenu(u)}
                  rows={[
                    ['Permissions', <PermissionBadges permissions={u.permissions} />],
                    ['Groups', <GroupNames ids={u.groups} groups={allGroups} />],
                    ['Created', date(u.created_at)],
                  ]}
                />
              ))}
            </MobileList>
            <div className='overflow-x-auto border-t border-kumo-fill max-md:hidden'>
              <Table>
                <Table.Header>
                  <Table.Row>
                    <Table.Head>Username</Table.Head>
                    <Table.Head>Permissions</Table.Head>
                    <Table.Head>Groups</Table.Head>
                    <Table.Head className='w-36'>Created</Table.Head>
                    {actionsHead}
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {users.data.map((u) => (
                    <Table.Row key={u.username}>
                      <Table.Cell>
                        <span className='flex items-center gap-2'>{userName(u)}</span>
                      </Table.Cell>
                      <Table.Cell>
                        <PermissionBadges permissions={u.permissions} />
                      </Table.Cell>
                      <Table.Cell className='min-w-32'>
                        <GroupNames ids={u.groups} groups={allGroups} />
                      </Table.Cell>
                      <Table.Cell className='text-kumo-subtle'>{date(u.created_at)}</Table.Cell>
                      <Table.Cell className='text-right'>{userMenu(u)}</Table.Cell>
                    </Table.Row>
                  ))}
                </Table.Body>
              </Table>
            </div>
          </>
        )}
      </Card>

      <Card
        id='groups'
        title='Groups'
        flush
        sub='A group shares zones with its users, API tokens and single sign-on groups, each zone with View, Edit or Manage access.'
        actions={
          <Button ref={addGroupRef} size='sm' variant='primary' icon={<PlusIcon />} onClick={() => setEditGroup(null)}>
            Add group
          </Button>
        }
      >
        {!groups.data ? (
          <LoadState error={groups.error} retry={groups.reload} what='the groups' />
        ) : groups.data.length === 0 ? (
          <Empty icon={<UsersIcon />} title='No groups yet'>
            <p>Add a group to let people work on some zones only.</p>
          </Empty>
        ) : (
          <>
            <MobileList>
              {groups.data.map((g) => (
                <MobileItem
                  key={g.id}
                  title={<span className='min-w-0 wrap-anywhere'>{g.name}</span>}
                  menu={groupMenu(g)}
                  rows={[
                    ...(g.description ? ([['Description', g.description]] as [string, ReactNode][]) : []),
                    ['Zones', <GroupZones g={g} zoneName={zoneName} />],
                    ['Members', <GroupMembers g={g} tokens={tokens.data ?? []} />],
                  ]}
                />
              ))}
            </MobileList>
            <div className='overflow-x-auto border-t border-kumo-fill max-md:hidden'>
              <Table>
                <Table.Header>
                  <Table.Row>
                    <Table.Head>Group</Table.Head>
                    <Table.Head>Zones</Table.Head>
                    <Table.Head>Members</Table.Head>
                    {actionsHead}
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {groups.data.map((g) => (
                    <Table.Row key={g.id}>
                      <Table.Cell className='min-w-40'>
                        <span className='block font-medium'>{g.name}</span>
                        {g.description && <span className='block text-sm text-kumo-subtle'>{g.description}</span>}
                      </Table.Cell>
                      <Table.Cell>
                        <GroupZones g={g} zoneName={zoneName} />
                      </Table.Cell>
                      <Table.Cell>
                        <GroupMembers g={g} tokens={tokens.data ?? []} />
                      </Table.Cell>
                      <Table.Cell className='text-right'>{groupMenu(g)}</Table.Cell>
                    </Table.Row>
                  ))}
                </Table.Body>
              </Table>
            </div>
          </>
        )}
      </Card>

      <Card
        id='tokens'
        title='API tokens'
        flush
        sub='Everything the UI does is available through the REST API. Tokens get permissions and groups like users.'
        actions={
          <Button ref={addTokenRef} size='sm' variant='primary' icon={<PlusIcon />} onClick={() => setEditToken(null)}>
            Create token
          </Button>
        }
      >
        {!tokens.data ? (
          <LoadState error={tokens.error} retry={tokens.reload} what='the API tokens' />
        ) : tokens.data.length === 0 ? (
          <Empty icon={<KeyIcon />} title='No API tokens yet'>
            <p>Create a token to use the REST API from scripts, e.g. Ansible or Terraform.</p>
          </Empty>
        ) : (
          <>
            <MobileList>
              {tokens.data.map((t) => (
                <MobileItem
                  key={t.id}
                  title={<span className='min-w-0 wrap-anywhere'>{t.name}</span>}
                  menu={tokenMenu(t)}
                  rows={[
                    ['Permissions', <PermissionBadges permissions={t.permissions} />],
                    ['Groups', <GroupNames ids={t.groups} groups={allGroups} />],
                    ['Created', date(t.created_at)],
                    ['Last used', timeAgo(t.last_used)],
                  ]}
                />
              ))}
            </MobileList>
            <div className='overflow-x-auto border-t border-kumo-fill max-md:hidden'>
              <Table>
                <Table.Header>
                  <Table.Row>
                    <Table.Head>Name</Table.Head>
                    <Table.Head>Permissions</Table.Head>
                    <Table.Head>Groups</Table.Head>
                    <Table.Head className='w-32'>Created</Table.Head>
                    <Table.Head className='w-32'>Last used</Table.Head>
                    {actionsHead}
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {tokens.data.map((t) => (
                    <Table.Row key={t.id}>
                      <Table.Cell className='font-medium'>{t.name}</Table.Cell>
                      <Table.Cell>
                        <PermissionBadges permissions={t.permissions} />
                      </Table.Cell>
                      <Table.Cell className='min-w-32'>
                        <GroupNames ids={t.groups} groups={allGroups} />
                      </Table.Cell>
                      <Table.Cell className='text-kumo-subtle'>{date(t.created_at)}</Table.Cell>
                      <Table.Cell className='text-kumo-subtle'>{timeAgo(t.last_used)}</Table.Cell>
                      <Table.Cell className='text-right'>{tokenMenu(t)}</Table.Cell>
                    </Table.Row>
                  ))}
                </Table.Body>
              </Table>
            </div>
          </>
        )}
      </Card>

      {!sso.data ? <LoadState error={sso.error} retry={sso.reload} what='the single sign-on settings' /> : <SsoCard info={sso.data} onChanged={sso.reload} />}

      {editUser !== undefined && <UserModal user={editUser} groups={allGroups} passwords={passwords} onClose={() => setEditUser(undefined)} onSaved={reloadAll} />}
      {editToken !== undefined && <TokenModal token={editToken} groups={allGroups} onClose={() => setEditToken(undefined)} onSaved={reloadAll} />}
      {editGroup !== undefined && (
        <GroupModal group={editGroup} zones={zones.data ?? []} users={users.data ?? []} tokens={tokens.data ?? []} sso={!!sso.data?.enabled} onClose={() => setEditGroup(undefined)} onSaved={reloadAll} />
      )}
      {del && (
        <Confirm
          title={DELETE_TEXT[del.kind].title(del.label)}
          confirmLabel={DELETE_TEXT[del.kind].confirm}
          onClose={() => setDel(null)}
          onConfirm={async () => {
            const menuLabels = (list: string[], i: number) => [list[i + 1], list[i - 1]].filter((l): l is string => !!l);
            const neighbours =
              del.kind === 'user'
                ? menuLabels(
                    (users.data ?? []).map((u) => `user ${u.username}`),
                    (users.data ?? []).findIndex((u) => u.username === del.id)
                  )
                : del.kind === 'group'
                  ? menuLabels(
                      (groups.data ?? []).map((g) => `group ${g.name}`),
                      (groups.data ?? []).findIndex((g) => g.id === del.id)
                    )
                  : menuLabels(
                      (tokens.data ?? []).map((t) =>
                        tokenLabel(
                          t,
                          (tokens.data ?? []).filter((x) => x.id !== del.id)
                        )
                      ),
                      (tokens.data ?? []).findIndex((t) => t.id === del.id)
                    );
            const fallback = { user: addUserRef, group: addGroupRef, token: addTokenRef }[del.kind].current;
            await api.del(DELETE_TEXT[del.kind].path(del.id));
            toast(DELETE_TEXT[del.kind].done(del.label));
            await Promise.all([users.reload(), tokens.reload(), groups.reload()]);
            focusAfterRemoval(neighbours, fallback);
          }}
        >
          {DELETE_TEXT[del.kind].body}
        </Confirm>
      )}
    </Page>
  );
}
