import { useEffect, useState } from 'react';
import { KeyRound } from 'lucide-react';
import { api, type AuthConfig, type Caller } from '../api';
import { Logo, brandClass } from '../App';
import { FormError, errMsg } from '../components/ui';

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
    <div className='grid min-h-screen grid-cols-1 place-items-center bg-bg p-5'>
      <div className='w-full max-w-[400px]'>
        <div className={`${brandClass} mb-[18px] justify-center text-[22px]`}>
          <Logo size={34} /> WarrenDNS
        </div>
        <form className='rounded-lg border border-line bg-surface shadow-card' onSubmit={submit}>
          <div className='flex flex-col gap-3.5 p-7'>
            <h2>Sign in</h2>
            <FormError>{error}</FormError>
            {oidc && (
              <>
                <a className='btn btn-primary justify-center' href='/api/auth/oidc/login'>
                  <KeyRound /> Sign in with {config.provider_name || 'single sign-on'}
                </a>
                {local && (
                  <div className="flex items-center gap-2.5 text-xs text-faint before:h-px before:flex-1 before:bg-line before:content-[''] after:h-px after:flex-1 after:bg-line after:content-['']">
                    or use a local account
                  </div>
                )}
              </>
            )}
            {local && <LocalForm username={username} setUsername={setUsername} password={password} setPassword={setPassword} busy={busy} primary={!oidc} />}
          </div>
        </form>
      </div>
    </div>
  );
}

function LocalForm({
  username,
  setUsername,
  password,
  setPassword,
  busy,
  primary,
}: {
  username: string;
  setUsername: (v: string) => void;
  password: string;
  setPassword: (v: string) => void;
  busy: boolean;
  primary: boolean;
}) {
  return (
    <>
      <div className='flex min-w-0 flex-col gap-[5px] [&>label]:text-small [&>label]:font-semibold [&>label]:text-muted'>
        <label htmlFor='u'>Username</label>
        <input id='u' className='input' autoComplete='username' value={username} onChange={(e) => setUsername(e.target.value)} />
      </div>
      <div className='flex min-w-0 flex-col gap-[5px] [&>label]:text-small [&>label]:font-semibold [&>label]:text-muted'>
        <label htmlFor='p'>Password</label>
        <input id='p' className='input' type='password' autoComplete='current-password' autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
      </div>
      <button className={`btn ${primary ? 'btn-primary' : ''} justify-center`} disabled={busy || !password}>
        {busy ? 'Signing in…' : 'Sign in'}
      </button>
      <p className='text-small text-muted'>
        {primary ? (
          <>
            The first password of the local <code>admin</code> account is printed in the controller's log.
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
