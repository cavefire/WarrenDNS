import { Fragment, useState } from 'react';
import { Copy, KeyRound, LogIn, Pencil, Plus, Trash, User, UserPlus, Users, X } from 'lucide-react';
import { api, MIN_PASSWORD, PERMISSIONS, timeAgo, ZONE_LEVELS, zoneLevelLabel, type ApiTokenInfo, type Group, type OidcInfo, type Permission, type UserInfo, type ZoneLevel } from '../api';
import { Card, CheckList, Confirm, PermissionBadges, Empty, Field, FormError, LoadState, Modal, Notice, PageHead, Toggle, errMsg, useLoad, useSession, useToast } from '../components/ui';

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

const none = <span className='text-faint'>-</span>;

function GroupNames({ ids, groups }: { ids: string[]; groups: Group[] }) {
  const names = ids.map((id) => groups.find((g) => g.id === id)?.name).filter(Boolean);
  if (!names.length) return none;
  return <span className='text-small'>{names.join(', ')}</span>;
}

function UserModal({ user, groups, passwords, onClose, onSaved }: { user: UserInfo | null; groups: Group[]; passwords: boolean; onClose: () => void; onSaved: () => void }) {
  const [username, setUsername] = useState(user?.username ?? '');
  const [password, setPassword] = useState('');
  const [permissions, setPermissions] = useState<Permission[]>(user?.permissions ?? []);
  const [memberOf, setMemberOf] = useState<string[]>(user?.groups ?? []);
  const [error, setError] = useState('');
  const toast = useToast();
  const breakGlass = user?.username === 'admin';
  const save = async () => {
    try {
      const body = { permissions, groups: memberOf };
      if (user) await api.put(`/api/users/${encodeURIComponent(user.username)}`, { ...body, password: password || null });
      else await api.post('/api/users', { ...body, username, password });
      toast(user ? `User ${user.username} saved` : `User ${username} added`);
      onSaved();
      onClose();
    } catch (e) {
      setError(errMsg(e));
    }
  };
  return (
    <Modal
      title={user ? `Edit ${user.username}` : 'Add local user'}
      onClose={onClose}
      footer={
        <>
          <button className='btn' onClick={onClose}>
            Cancel
          </button>
          <button className='btn btn-primary' onClick={save}>
            Save
          </button>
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
  const toast = useToast();
  const save = async () => {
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
    }
  };
  const nothing = !permissions.length && !memberOf.length;
  return (
    <Modal
      title={token ? `Edit token ${token.name}` : 'Create API token'}
      onClose={onClose}
      footer={
        secret ? (
          <button className='btn btn-primary' onClick={onClose}>
            Done
          </button>
        ) : (
          <>
            <button className='btn' type='button' onClick={onClose}>
              Cancel
            </button>
            <button className='btn btn-primary' type='submit' form='token-form' disabled={!name.trim()}>
              {token ? 'Save' : 'Create token'}
            </button>
          </>
        )
      }
    >
      <FormError>{error}</FormError>
      {secret ? (
        <>
          <Notice warn>Copy the token now. It is stored only as a hash and cannot be shown again.</Notice>
          <div className='flex flex-wrap items-center gap-2.5'>
            <code className='flex-1 rounded border border-line bg-surface-2 p-2.5 font-mono text-xs break-all'>{secret}</code>
            <button className='btn' onClick={() => navigator.clipboard.writeText(secret).then(() => toast('Copied'))}>
              <Copy /> Copy
            </button>
          </div>
          <p className='text-small text-muted'>
            Use it as <code>Authorization: Bearer {secret.slice(0, 10)}…</code> with the REST API under <code>/api/</code>.
          </p>
        </>
      ) : (
        <form
          id='token-form'
          className='flex flex-col gap-3.5'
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
  const toast = useToast();
  const zoneName = (id: string) => zones.find((z) => z.id === id)?.name ?? id;
  const free = zones.filter((z) => !grants.some(([id]) => id === z.id));

  const save = async () => {
    try {
      const body = { name, description, sso_groups: groupList(ssoGroups), zones: Object.fromEntries(grants), users: members, tokens: tokenMembers };
      if (group) await api.put(`/api/groups/${group.id}`, body);
      else await api.post('/api/groups', body);
      toast(group ? `Group ${name} saved` : `Group ${name} added`);
      onSaved();
      onClose();
    } catch (e) {
      setError(errMsg(e));
    }
  };

  return (
    <Modal
      wide
      title={group ? `Edit ${group.name}` : 'Add group'}
      onClose={onClose}
      footer={
        <>
          <button className='btn' onClick={onClose}>
            Cancel
          </button>
          <button className='btn btn-primary' disabled={!name.trim()} onClick={save}>
            Save
          </button>
        </>
      }
    >
      <FormError>{error}</FormError>
      <div className='grid grid-cols-2 gap-4 max-sm:grid-cols-1'>
        <Field label='Name'>
          <input className='input' autoFocus={!group} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label='Description'>
          <input className='input' value={description} placeholder='Optional' onChange={(e) => setDescription(e.target.value)} />
        </Field>
      </div>

      <fieldset className='flex min-w-0 flex-col gap-1.25'>
        <legend className='mb-1.25 text-small font-semibold text-muted'>Zones</legend>
        {zones.length === 0 ? (
          <p className='rounded-md border border-dashed border-line px-3 py-2.5 text-small text-faint'>There are no zones in the cluster yet.</p>
        ) : (
          <div className='rounded-md border border-line *:border-b *:border-line-soft *:last:border-b-0'>
            {grants.map(([id, level], i) => (
              <div key={id} className='flex items-center gap-2.5 py-1.5 pr-1.5 pl-3'>
                <span className='min-w-0 flex-1 truncate font-medium' title={zoneName(id)}>
                  {zoneName(id)}
                </span>
                <select
                  className='input w-32 flex-none'
                  aria-label={`Access to ${zoneName(id)}`}
                  title={ZONE_LEVELS.find((l) => l.id === level)?.hint}
                  value={level}
                  onChange={(e) => setGrants(grants.map((g, j) => (j === i ? [id, e.target.value as ZoneLevel] : g)))}
                >
                  {ZONE_LEVELS.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.label}
                    </option>
                  ))}
                </select>
                <button className='btn btn-ghost btn-sm btn-icon' aria-label={`Remove ${zoneName(id)}`} title='Remove' onClick={() => setGrants(grants.filter((_, j) => j !== i))}>
                  <X />
                </button>
              </div>
            ))}
            {grants.length === 0 && <p className='px-3 py-2.5 text-small text-faint'>No zones yet. Members see only the zones added here.</p>}
            {free.length > 0 && (
              <div className='bg-surface-2 px-3 py-2'>
                <select className='input max-w-72' aria-label='Add a zone' value='' onChange={(e) => e.target.value && setGrants([...grants, [e.target.value, 'view']])}>
                  <option value=''>Add a zone…</option>
                  {free.map((z) => (
                    <option key={z.id} value={z.id}>
                      {z.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
        )}
        <dl className='mt-0.5 grid grid-cols-[auto_1fr] gap-x-2.5 gap-y-0.5 text-xs text-faint'>
          {ZONE_LEVELS.map((l) => (
            <Fragment key={l.id}>
              <dt className='font-semibold text-muted'>{l.label}</dt>
              <dd>{l.hint}.</dd>
            </Fragment>
          ))}
        </dl>
      </fieldset>

      <div className='grid grid-cols-2 gap-4 max-sm:grid-cols-1'>
        <CheckList label='Local users' options={users.map((u) => ({ id: u.username, label: u.username }))} value={members} onChange={setMembers} empty='No local users.' />
        <CheckList label='API tokens' options={tokens.map((t) => ({ id: t.id, label: t.name }))} value={tokenMembers} onChange={setTokenMembers} empty='No API tokens.' />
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
  const [s, setS] = useState(info);
  const [secret, setSecret] = useState('');
  const asText = (i: OidcInfo) => Object.fromEntries(PERMISSIONS.map((p) => [p.id, (i.permission_groups[p.id] ?? []).join(', ')])) as Record<Permission, string>;
  const [mapped, setMapped] = useState(asText(info));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const redirect = s.redirect_url || info.suggested_redirect_url;
  const set = (p: Partial<OidcInfo>) => setS({ ...s, ...p });
  // only allow turning it off from an SSO session, proves SSO works
  const canTurnOffLocal = s.enabled && (me.via === 'oidc' || !info.local_login);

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
      setSecret('');
      setMapped(asText(saved));
      onChanged();
      toast(saved.enabled ? 'Single sign-on saved' : 'Single sign-on turned off');
    } catch (e) {
      setError(errMsg(e));
      // failed check can turn password login back on
      api
        .get<OidcInfo>('/api/auth/oidc')
        .then((cur) => setS((prev) => ({ ...prev, local_login: cur.local_login })))
        .catch(() => {});
      onChanged();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title='Single sign-on' sub='Sign in with an OpenID Connect provider such as Authentik, Keycloak or Microsoft Entra ID. Permissions and groups come from the groups in the ID token at every sign-in.'>
      <div className='flex flex-col gap-4 px-5 py-4.5'>
        <FormError>{error}</FormError>
        <Toggle checked={s.enabled} onChange={(v) => set({ enabled: v, local_login: v ? s.local_login : true })} label='Single sign-on' />
        {s.enabled && (
          <>
            <div className='grid grid-cols-2 gap-4 max-[1000px]:grid-cols-1'>
              <Field label='Issuer URL' hint='From the provider, e.g. https://auth.example.com/application/o/warrendns/. Its discovery document is read when you save.'>
                <input className='input' value={s.issuer} onChange={(e) => set({ issuer: e.target.value })} />
              </Field>
              <Field label='Name on the sign-in button' hint='Shown as "Sign in with …". Empty: single sign-on.'>
                <input className='input' value={s.provider_name} placeholder='single sign-on' onChange={(e) => set({ provider_name: e.target.value })} />
              </Field>
              <Field label='Client ID'>
                <input className='input' autoComplete='off' value={s.client_id} onChange={(e) => set({ client_id: e.target.value })} />
              </Field>
              <Field label='Client secret' hint={info.client_secret_set ? 'Set. Leave empty to keep it.' : 'Not set.'}>
                <input className='input' type='password' autoComplete='new-password' value={secret} placeholder={info.client_secret_set ? 'Saved' : ''} onChange={(e) => setSecret(e.target.value)} />
              </Field>
            </div>
            <Field label='Redirect URL' hint='Register this URL at the provider. It is the address of this controller in the browser, followed by /api/auth/oidc/callback.'>
              <div className='flex flex-wrap items-center gap-2.5'>
                <input className='input min-w-0 flex-1 font-mono text-small' aria-label='Redirect URL' value={redirect} onChange={(e) => set({ redirect_url: e.target.value })} />
                <button className='btn' type='button' onClick={() => navigator.clipboard.writeText(redirect).then(() => toast('Copied'))}>
                  <Copy /> Copy
                </button>
              </div>
            </Field>
            <Field label='Groups claim' hint='Claim of the ID token with the groups.'>
              <input className='input max-w-80' value={s.groups_claim} onChange={(e) => set({ groups_claim: e.target.value })} />
            </Field>
            <div className='mt-1 border-t border-line-soft pt-4'>
              <h3>Permissions from provider groups</h3>
              <p className='mt-1 text-small text-muted'>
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
            <Toggle checked={s.everyone_viewer} onChange={(v) => set({ everyone_viewer: v })} label='Anyone who signs in is a Cluster viewer' />
            <p className='-mt-2 text-small text-muted'>
              {s.everyone_viewer
                ? 'Everyone the provider signs in can see the whole cluster. The groups above add more.'
                : 'Only people who get a permission or a group from their provider groups get in. Everyone else sees "not in an allowed group".'}
            </p>
            <Toggle checked={s.local_login} disabled={!canTurnOffLocal && s.local_login} onChange={(v) => set({ local_login: v })} label='Password sign-in' />
            <p className='-mt-2 text-small text-muted'>
              {s.local_login
                ? me.via === 'oidc'
                  ? 'Local users, including admin, can sign in with their password. Turn it off to allow single sign-on only.'
                  : 'Local users, including admin, can sign in with their password. To allow single sign-on only, sign in with single sign-on as a user admin first.'
                : 'Off: only single sign-on. Passwords can neither be used nor changed, API tokens keep working.'}
            </p>
            {info.local_login_forced && (
              <Notice warn>
                <code>WARREN_LOCAL_LOGIN=on</code> is set on the controller: password sign-in works whatever this switch says. Remove it once single sign-on works again.
              </Notice>
            )}
          </>
        )}
        <div className='flex flex-wrap items-center gap-2'>
          <button className='btn btn-primary' disabled={busy} onClick={save}>
            {busy ? 'Checking the provider…' : 'Save'}
          </button>
        </div>
      </div>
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
  <th>
    <span className='sr-only'>Actions</span>
  </th>
);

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
  const allGroups = groups.data ?? [];
  // memberships show on users, tokens and groups alike
  const reloadAll = () => {
    users.reload();
    tokens.reload();
    groups.reload();
  };
  const zoneName = (id: string) => zones.data?.find((z) => z.id === id)?.name ?? id;

  return (
    <div className='mx-auto flex w-full max-w-310 flex-col gap-5'>
      <PageHead title='Users & groups' sub='Global permissions sit on users and API tokens. Groups share zones with their members. Single sign-on users get both from their identity provider groups.' />
      <Card
        title='Local users'
        sub={
          <>
            The <code>admin</code> account is the break-glass account: it works while password sign-in is on, and its password can be reset with <code>WARREN_ADMIN_PASSWORD</code>.
          </>
        }
        actions={
          passwords && (
            <button className='btn btn-primary' onClick={() => setEditUser(null)}>
              <UserPlus /> Add user
            </button>
          )
        }
      >
        {!passwords && (
          <div className='px-5 pt-4'>
            <Notice>Password sign-in is turned off under Single sign-on: local users can't sign in and passwords can't be set. Permissions and groups can still be changed.</Notice>
          </div>
        )}
        {!users.data ? (
          <LoadState error={users.error} retry={users.reload} what='the users' />
        ) : (
          <div className='overflow-x-auto'>
            <table className='tbl'>
              <thead>
                <tr>
                  <th>Username</th>
                  <th>Permissions</th>
                  <th>Groups</th>
                  <th>Created</th>
                  {actionsHead}
                </tr>
              </thead>
              <tbody>
                {users.data.map((u) => (
                  <tr key={u.username} className='hover:bg-[#fafbfc]'>
                    <td>
                      <b>{u.username}</b> {u.username === me.name && <span className='badge'>You</span>}
                    </td>
                    <td>
                      <PermissionBadges permissions={u.permissions} />
                    </td>
                    <td className='min-w-32'>
                      <GroupNames ids={u.groups} groups={allGroups} />
                    </td>
                    <td className='text-small text-muted'>{u.created_at ? new Date(u.created_at).toLocaleDateString() : '-'}</td>
                    <td className='text-right whitespace-nowrap'>
                      <button className='btn btn-ghost btn-sm btn-icon' aria-label={`Edit ${u.username}`} title='Edit' onClick={() => setEditUser(u)}>
                        <Pencil />
                      </button>
                      {u.username !== 'admin' && (
                        <button className='btn btn-ghost btn-sm btn-icon' aria-label={`Delete ${u.username}`} title='Delete' onClick={() => setDel({ kind: 'user', id: u.username, label: u.username })}>
                          <Trash />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card
        title='Groups'
        sub='A group shares zones with its users, API tokens and single sign-on groups, each zone with View, Edit or Manage access.'
        actions={
          <button className='btn btn-primary' onClick={() => setEditGroup(null)}>
            <Plus /> Add group
          </button>
        }
      >
        {!groups.data ? (
          <LoadState error={groups.error} retry={groups.reload} what='the groups' />
        ) : groups.data.length === 0 ? (
          <Empty icon={<Users />} title='No groups yet'>
            <p>Add a group to let people work on some zones only.</p>
          </Empty>
        ) : (
          <div className='overflow-x-auto'>
            <table className='tbl'>
              <thead>
                <tr>
                  <th>Group</th>
                  <th>Zones</th>
                  <th>Members</th>
                  {actionsHead}
                </tr>
              </thead>
              <tbody>
                {groups.data.map((g) => {
                  const zs = Object.entries(g.zones);
                  const userNames = g.users.join(', ');
                  const tokenNames = g.tokens.map((id) => tokens.data?.find((t) => t.id === id)?.name ?? id).join(', ');
                  const hasMembers = g.users.length + g.tokens.length + g.sso_groups.length > 0;
                  return (
                    <tr key={g.id} className='hover:bg-[#fafbfc]'>
                      <td className='min-w-40'>
                        <b>{g.name}</b>
                        {g.description && <div className='text-small text-muted'>{g.description}</div>}
                      </td>
                      <td>
                        {zs.length ? (
                          <span className='flex flex-wrap gap-1'>
                            {zs.map(([id, l]) => (
                              <span key={id} className='badge'>
                                {zoneName(id)} · {zoneLevelLabel(l)}
                              </span>
                            ))}
                          </span>
                        ) : (
                          none
                        )}
                      </td>
                      <td>
                        {hasMembers ? (
                          <span className='flex flex-wrap gap-1'>
                            {g.users.length > 0 && (
                              <span className='badge' title={userNames}>
                                <User /> {g.users.length} {g.users.length === 1 ? 'user' : 'users'}
                              </span>
                            )}
                            {g.tokens.length > 0 && (
                              <span className='badge' title={tokenNames}>
                                <KeyRound /> {g.tokens.length} {g.tokens.length === 1 ? 'token' : 'tokens'}
                              </span>
                            )}
                            {g.sso_groups.map((x) => (
                              <span key={x} className='badge' title='Single sign-on group'>
                                <LogIn /> {x}
                              </span>
                            ))}
                          </span>
                        ) : (
                          none
                        )}
                      </td>
                      <td className='text-right whitespace-nowrap'>
                        <button className='btn btn-ghost btn-sm btn-icon' aria-label={`Edit ${g.name}`} title='Edit' onClick={() => setEditGroup(g)}>
                          <Pencil />
                        </button>
                        <button className='btn btn-ghost btn-sm btn-icon' aria-label={`Delete ${g.name}`} title='Delete' onClick={() => setDel({ kind: 'group', id: g.id, label: g.name })}>
                          <Trash />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card
        title='API tokens'
        sub='Everything the UI does is available through the REST API. Tokens get permissions and groups like users.'
        actions={
          <button className='btn btn-primary' onClick={() => setEditToken(null)}>
            <KeyRound /> Create token
          </button>
        }
      >
        {!tokens.data ? (
          <LoadState error={tokens.error} retry={tokens.reload} what='the API tokens' />
        ) : tokens.data.length === 0 ? (
          <Empty icon={<KeyRound />} title='No API tokens' />
        ) : (
          <div className='overflow-x-auto'>
            <table className='tbl'>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Permissions</th>
                  <th>Groups</th>
                  <th>Created</th>
                  <th>Last used</th>
                  {actionsHead}
                </tr>
              </thead>
              <tbody>
                {tokens.data.map((t) => (
                  <tr key={t.id} className='hover:bg-[#fafbfc]'>
                    <td>
                      <b>{t.name}</b>
                    </td>
                    <td>
                      <PermissionBadges permissions={t.permissions} />
                    </td>
                    <td className='min-w-32'>
                      <GroupNames ids={t.groups} groups={allGroups} />
                    </td>
                    <td className='text-small text-muted'>{new Date(t.created_at).toLocaleDateString()}</td>
                    <td className='text-small text-muted'>{timeAgo(t.last_used)}</td>
                    <td className='text-right whitespace-nowrap'>
                      <button className='btn btn-ghost btn-sm btn-icon' aria-label={`Edit ${t.name}`} title='Edit' onClick={() => setEditToken(t)}>
                        <Pencil />
                      </button>
                      <button className='btn btn-ghost btn-sm btn-icon' aria-label={`Revoke ${t.name}`} title='Revoke' onClick={() => setDel({ kind: 'token', id: t.id, label: t.name })}>
                        <Trash />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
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
            await api.del(DELETE_TEXT[del.kind].path(del.id));
            toast(DELETE_TEXT[del.kind].done(del.label));
            reloadAll();
          }}
        >
          {DELETE_TEXT[del.kind].body}
        </Confirm>
      )}
    </div>
  );
}
