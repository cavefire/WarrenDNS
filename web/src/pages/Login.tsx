import { useEffect, useState, type ReactNode } from 'react';
import { Button, Input, LinkButton } from '@cloudflare/kumo';
import { BookOpenIcon, KeyIcon } from '@phosphor-icons/react';
import { api, DOCS_URL, type AuthConfig, type Caller } from '../api';
import { Logo, brandClass } from '../App';
import { FormError, errMsg } from '../components/ui';

export function AuthShell({ wide, docs, children }: { wide?: boolean; docs?: string; children: ReactNode }) {
  return (
    <main className='flex min-h-screen flex-col items-center justify-center bg-kumo-canvas px-4 py-10'>
      <div className={`w-full ${wide ? 'max-w-140' : 'max-w-100'}`}>
        <div className={`${brandClass} mb-6 justify-center text-xl`}>
          <Logo size={32} /> WarrenDNS
        </div>
        <div className='rounded-lg bg-kumo-base shadow-xs ring ring-kumo-line'>
          <div className='flex flex-col gap-4 p-6 max-md:p-5'>{children}</div>
        </div>
        {docs && (
          <div className='mt-5 flex justify-center text-sm text-kumo-subtle'>
            <a href={`${DOCS_URL}/${docs}`} target='_blank' rel='noreferrer' className='inline-flex items-center gap-1.5 text-kumo-subtle hover:text-kumo-default'>
              <BookOpenIcon size={14} /> Documentation
            </a>
          </div>
        )}
      </div>
    </main>
  );
}

export function AuthTitle({ title, sub }: { title: ReactNode; sub?: ReactNode }) {
  return (
    <div className='flex flex-col gap-1.5'>
      <h1 className='text-xl font-semibold text-kumo-default'>{title}</h1>
      {sub && <p className='leading-normal text-kumo-subtle'>{sub}</p>}
    </div>
  );
}

export default function Login({ onLogin }: { onLogin: (c: Caller) => void }) {
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(() => new URLSearchParams(location.search).get('error') ?? '');
  const [busy, setBusy] = useState(false);
  const [config, setConfig] = useState<AuthConfig>({ oidc: false, provider_name: '', local_login: true });
  const oidc = config.oidc;
  const local = config.local_login || !oidc;

  useEffect(() => {
    api
      .get<AuthConfig>('/api/auth/config')
      .then(setConfig)
      .catch(() => {});
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      onLogin(await api.post<Caller>('/api/auth/login', { username, password }));
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthShell docs='users-and-access'>
      <form className='flex flex-col gap-4' onSubmit={submit}>
        <AuthTitle title='Sign in' sub='Sign in to manage the DNS servers of this cluster.' />
        <FormError id='login-error'>{error}</FormError>
        {oidc && (
          <>
            <LinkButton href='/api/auth/oidc/login' variant='primary' icon={<KeyIcon />} className='w-full justify-center'>
              Sign in with {config.provider_name || 'single sign-on'}
            </LinkButton>
            {local && (
              <div className="flex items-center gap-2.5 text-xs text-kumo-subtle before:h-px before:flex-1 before:bg-kumo-line before:content-[''] after:h-px after:flex-1 after:bg-kumo-line after:content-['']">
                or use a local account
              </div>
            )}
          </>
        )}
        {local && <LocalForm username={username} setUsername={setUsername} password={password} setPassword={setPassword} busy={busy} primary={!oidc} failed={!!error} />}
      </form>
    </AuthShell>
  );
}

function LocalForm({
  username,
  setUsername,
  password,
  setPassword,
  busy,
  primary,
  failed,
}: {
  username: string;
  setUsername: (v: string) => void;
  password: string;
  setPassword: (v: string) => void;
  busy: boolean;
  primary: boolean;
  failed: boolean;
}) {
  const err = failed ? { 'aria-invalid': true, 'aria-describedby': 'login-error' } : {};
  return (
    <>
      <Input id='u' label='Username' autoComplete='username' {...err} value={username} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setUsername(e.target.value)} />
      <Input id='p' label='Password' type='password' autoComplete='current-password' autoFocus {...err} value={password} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setPassword(e.target.value)} />
      <Button type='submit' variant={primary ? 'primary' : 'secondary'} className='w-full justify-center' loading={busy} disabled={!password}>
        Sign in
      </Button>
      <p className='text-sm text-kumo-subtle'>
        {primary ? (
          <>
            Use the <code>admin</code> password chosen in the setup wizard. If the controller was set up without the wizard, its first password is printed in the controller's log.
          </>
        ) : (
          <>
            The local <code>admin</code> account also works when the identity provider is down.
          </>
        )}
      </p>
    </>
  );
}
