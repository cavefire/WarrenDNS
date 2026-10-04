import { useState } from 'react';
import { Copy, KeyRound, Pencil, Plus, Trash2, Users } from 'lucide-react';
import { api, MIN_PASSWORD, timeAgo, type ApiTokenInfo, type OidcInfo, type Role, type UserInfo } from '../api';
import { Card, Confirm, Empty, Field, FormError, LoadState, Modal, Notice, PageHead, Toggle, errMsg, useIsAdmin, useLoad, useSession, useToast } from '../components/ui';

function UserModal({ user, passwords, onClose, onSaved }: { user: UserInfo | null; passwords: boolean; onClose: () => void; onSaved: () => void }) {
  const [username, setUsername] = useState(user?.username ?? '');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<Role>(user?.role ?? 'viewer');
  const [error, setError] = useState('');
  const toast = useToast();
  const save = async () => {
    try {
      if (user) await api.put(`/api/users/${encodeURIComponent(user.username)}`, { role, password: password || null });
      else await api.post('/api/users', { username, password, role });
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
      <Field label='Role'>
        <select className='input' value={role} disabled={user?.username === 'admin'} onChange={(e) => setRole(e.target.value as Role)}>
          <option value='admin'>Admin: can change everything</option>
          <option value='viewer'>Read-only</option>
        </select>
      </Field>
    </Modal>
  );
}

function TokenModal({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState('');
  const [role, setRole] = useState<Role>('admin');
  const [secret, setSecret] = useState('');
  const [error, setError] = useState('');
  const toast = useToast();
  const create = async () => {
    try {
      const r = await api.post<{ token: string }>('/api/tokens', { name, role });
      setSecret(r.token);
      onSaved();
    } catch (e) {
      setError(errMsg(e));
    }
  };
  return (
    <Modal
      title='Create API token'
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
              Create token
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
            <code className='rounded border border-line bg-surface-2 px-1.5 py-px font-mono text-xs break-all flex-1 p-2.5'>{secret}</code>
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
            if (name.trim()) create();
          }}
        >
          <Field label='Name' hint='Where the token is used, e.g. ansible or terraform.'>
            <input className='input' autoFocus value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label='Role'>
            <select className='input' value={role} onChange={(e) => setRole(e.target.value as Role)}>
              <option value='admin'>Admin: read and write</option>
              <option value='viewer'>Read-only</option>
            </select>
          </Field>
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

function SsoCard({ info, onChanged }: { info: OidcInfo; onChanged: () => void }) {
  const { me } = useSession();
  const toast = useToast();
  const [s, setS] = useState(info);
  const [secret, setSecret] = useState('');
  const [admins, setAdmins] = useState(info.admin_groups.join(', '));
  const [viewers, setViewers] = useState(info.viewer_groups.join(', '));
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
        admin_groups: groupList(admins),
        viewer_groups: groupList(viewers),
        everyone_viewer: s.everyone_viewer,
        local_login: s.local_login,
      });
      setS(saved);
      setSecret('');
      setAdmins(saved.admin_groups.join(', '));
      setViewers(saved.viewer_groups.join(', '));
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
    <Card
      title='Single sign-on'
      sub='Sign in with an OpenID Connect provider such as Authentik, Keycloak or Microsoft Entra ID. The role comes from the groups in the ID token at every sign-in.'
    >
      <div className='flex flex-col gap-4 px-5 py-[18px]'>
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
            <div className='grid grid-cols-3 gap-4 max-[1000px]:grid-cols-1'>
              <Field label='Admin groups' hint='Comma-separated. Members get the admin role.'>
                <input className='input' value={admins} onChange={(e) => setAdmins(e.target.value)} />
              </Field>
              <Field label='Viewer groups' hint='Comma-separated. Members get read-only access.'>
                <input className='input' value={viewers} onChange={(e) => setViewers(e.target.value)} />
              </Field>
              <Field label='Groups claim' hint='Claim of the ID token with the groups.'>
                <input className='input' value={s.groups_claim} onChange={(e) => set({ groups_claim: e.target.value })} />
              </Field>
            </div>
            <Toggle checked={s.everyone_viewer} onChange={(v) => set({ everyone_viewer: v })} label='Anyone who signs in is a viewer' />
            <p className='-mt-2 text-small text-muted'>
              {s.everyone_viewer
                ? 'Everyone the provider signs in gets read-only access, members of the admin groups get the admin role.'
                : 'Only members of the admin and viewer groups get in. Everyone else sees "not in an allowed group".'}
            </p>
            <Toggle checked={s.local_login} disabled={!canTurnOffLocal && s.local_login} onChange={(v) => set({ local_login: v })} label='Password sign-in' />
            <p className='-mt-2 text-small text-muted'>
              {s.local_login
                ? me.via === 'oidc'
                  ? 'Local users, including admin, can sign in with their password. Turn it off to allow single sign-on only.'
                  : 'Local users, including admin, can sign in with their password. To allow single sign-on only, sign in with single sign-on as an admin first.'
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
}export default function Access() {
  const admin = useIsAdmin();
  const { me } = useSession();
  const users = useLoad(() => (admin ? api.get<UserInfo[]>('/api/users') : Promise.resolve([])));
  const tokens = useLoad(() => (admin ? api.get<ApiTokenInfo[]>('/api/tokens') : Promise.resolve([])));
  const sso = useLoad(() => (admin ? api.get<OidcInfo>('/api/auth/oidc') : Promise.resolve(null)));
  const passwords = !sso.data || !sso.data.enabled || sso.data.local_login || sso.data.local_login_forced;
  const [editUser, setEditUser] = useState<UserInfo | null | undefined>(undefined);
  const [newToken, setNewToken] = useState(false);
  const [del, setDel] = useState<{ kind: 'user' | 'token'; id: string; label: string } | null>(null);
  const toast = useToast();

  if (!admin) {
    return (
      <div className='mx-auto flex w-full max-w-[1240px] flex-col gap-5'>
        <PageHead title='Users & API tokens' />
        <Notice>
          You are signed in as <b>{me.name}</b> with read-only access. Managing users and tokens needs the admin role.
        </Notice>
      </div>
    );
  }

  return (
    <div className='mx-auto flex w-full max-w-[1240px] flex-col gap-5'>
      <PageHead title='Users & API tokens' sub='Local accounts and tokens for scripts and configuration management. Single sign-on users get their role from their identity provider groups.' />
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
              <Plus /> Add user
            </button>
          )
        }
      >
        {!passwords && (
          <div className='px-5 pt-4'>
            <Notice>Password sign-in is turned off under Single sign-on: local users can't sign in and passwords can't be set. Roles can still be changed.</Notice>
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
                  <th>Role</th>
                  <th>Created</th>
                  <th>
                    <span className='sr-only'>Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {users.data.map((u) => (
                  <tr key={u.username} className='hover:bg-[#fafbfc]'>
                    <td>
                      <b>{u.username}</b> {u.username === me.name && <span className='badge'>You</span>}
                    </td>
                    <td>{u.role === 'admin' ? <span className='badge info'>Admin</span> : <span className='badge'>Read-only</span>}</td>
                    <td className='text-muted text-small'>{u.created_at ? new Date(u.created_at).toLocaleDateString() : '-'}</td>
                    <td className='text-right whitespace-nowrap'>
                      <button className='btn btn-ghost btn-sm btn-icon' aria-label={`Edit ${u.username}`} title='Edit' onClick={() => setEditUser(u)}>
                        <Pencil />
                      </button>
                      {u.username !== 'admin' && (
                        <button className='btn btn-ghost btn-sm btn-icon' aria-label={`Delete ${u.username}`} title='Delete' onClick={() => setDel({ kind: 'user', id: u.username, label: u.username })}>
                          <Trash2 />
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
      {!sso.data ? <LoadState error={sso.error} retry={sso.reload} what='the single sign-on settings' /> : <SsoCard info={sso.data} onChanged={sso.reload} />}
      <Card
        title='API tokens'
        sub='Everything the UI does is available through the REST API.'
        actions={
          <button className='btn btn-primary' onClick={() => setNewToken(true)}>
            <KeyRound /> Create token
          </button>
        }
      >
        {!tokens.data ? (
          <LoadState error={tokens.error} retry={tokens.reload} what='the API tokens' />
        ) : tokens.data.length === 0 ? (
          <Empty icon={<Users />} title='No API tokens' />
        ) : (
          <div className='overflow-x-auto'>
            <table className='tbl'>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Role</th>
                  <th>Created</th>
                  <th>Last used</th>
                  <th>
                    <span className='sr-only'>Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {tokens.data.map((t) => (
                  <tr key={t.id} className='hover:bg-[#fafbfc]'>
                    <td>
                      <b>{t.name}</b>
                    </td>
                    <td>{t.role === 'admin' ? <span className='badge info'>Admin</span> : <span className='badge'>Read-only</span>}</td>
                    <td className='text-muted text-small'>{new Date(t.created_at).toLocaleDateString()}</td>
                    <td className='text-muted text-small'>{timeAgo(t.last_used)}</td>
                    <td className='text-right whitespace-nowrap'>
                      <button className='btn btn-ghost btn-sm btn-icon' aria-label={`Revoke ${t.name}`} title='Revoke' onClick={() => setDel({ kind: 'token', id: t.id, label: t.name })}>
                        <Trash2 />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {editUser !== undefined && <UserModal user={editUser} passwords={passwords} onClose={() => setEditUser(undefined)} onSaved={users.reload} />}
      {newToken && <TokenModal onClose={() => setNewToken(false)} onSaved={tokens.reload} />}
      {del && (
        <Confirm
          title={del.kind === 'user' ? `Delete user ${del.label}?` : `Revoke token ${del.label}?`}
          confirmLabel={del.kind === 'user' ? 'Delete' : 'Revoke'}
          onClose={() => setDel(null)}
          onConfirm={async () => {
            await api.del(del.kind === 'user' ? `/api/users/${encodeURIComponent(del.id)}` : `/api/tokens/${del.id}`);
            toast(del.kind === 'user' ? `User ${del.label} deleted` : 'Token revoked');
            (del.kind === 'user' ? users : tokens).reload();
          }}
        >
          {del.kind === 'user' ? 'The user is signed out everywhere.' : 'Scripts using this token stop working immediately.'}
        </Confirm>
      )}
    </div>
  );
}
