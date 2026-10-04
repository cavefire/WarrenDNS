import { useEffect, useState } from 'react';
import { ArrowLeft, ArrowRight, CheckCircle2, Loader2, Network, Server, XCircle } from 'lucide-react';
import { api, MIN_PASSWORD, type Joining, type SetupInfo } from '../api';
import { Logo, brandClass } from '../App';
import { FormError, errMsg } from '../components/ui';

type Mode = 'choose' | 'controller' | 'node' | 'starting';

function Codes({ node, controller, controllerName }: { node: string; controller: string; controllerName: string }) {
  return (
    <div className='grid grid-cols-2 gap-3'>
      <div className='min-w-0 rounded-lg border border-line bg-surface-2 px-3.5 py-3'>
        <div className='text-xs font-semibold text-muted'>This server</div>
        <div className='mt-1 font-mono text-xl font-bold tracking-[.04em] whitespace-nowrap'>{node}</div>
      </div>
      <div className='min-w-0 rounded-lg border border-line bg-surface-2 px-3.5 py-3'>
        <div className='text-xs font-semibold text-muted'>Controller</div>
        <div className='mt-1 font-mono text-xl font-bold tracking-[.04em] whitespace-nowrap'>{controller}</div>
        <div className='mt-0.5 truncate text-xs text-faint'>{controllerName}</div>
      </div>
    </div>
  );
}

export default function Setup({ info }: { info: SetupInfo }) {
  const [mode, setMode] = useState<Mode>('choose');
  const [joining, setJoining] = useState<Joining | null>(info.joining ?? null);
  const [joined, setJoined] = useState(false);
  const [name, setName] = useState(info.name ?? '');
  const [password, setPassword] = useState('');
  const [password2, setPassword2] = useState('');
  const [controller, setController] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // Poll until the real server is up
  useEffect(() => {
    if (mode !== 'starting') return;
    const t = setInterval(async () => {
      try {
        const s = await api.get<SetupInfo>('/api/setup');
        if (!s.setup) location.assign('/login');
      } catch {
        /* restarting */
      }
    }, 1000);
    return () => clearInterval(t);
  }, [mode]);

  useEffect(() => {
    if (!joining || joining.status !== 'pending' || joined) return;
    const t = setInterval(async () => {
      try {
        const s = await api.get<SetupInfo>('/api/setup');
        if (!s.setup) setJoined(true);
        else if (s.joining) setJoining(s.joining);
      } catch {
        /* switching over to node mode */
      }
    }, 2000);
    return () => clearInterval(t);
  }, [joining, joined]);

  const submitController = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password !== password2) return setError('The passwords do not match.');
    setBusy(true);
    setError('');
    try {
      await api.post('/api/setup/controller', { name, password });
      setMode('starting');
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  const submitNode = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await api.post<{ joining: Joining }>('/api/setup/node', { name, controller_url: controller });
      setJoining(r.joining);
      if (r.joining.status === 'approved') setJoined(true);
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  const startOver = async () => {
    await api.del('/api/setup/node').catch(() => {});
    setJoining(null);
    setJoined(false);
    setMode('node');
  };

  let body: React.ReactNode;
  if (joining) {
    const status = joined ? 'approved' : joining.status;
    if (status === 'approved') {
      body = (
        <>
          <div className='flex items-start gap-3 [&>svg]:size-7 [&>svg]:flex-none [&>svg]:text-ok'>
            <CheckCircle2 />
            <div className='flex flex-col gap-2.5'>
              <h2>{joining.name} joined the cluster</h2>
              <p className='leading-normal text-muted'>
                It downloads the configuration from <b>{joining.controller_name}</b> and answers DNS within a few seconds. This server has no interface of its own: you manage it on the controller.
              </p>
            </div>
          </div>
          <a className='btn btn-primary justify-center' href={`${joining.controller_url}/nodes`}>
            Open the controller <ArrowRight />
          </a>
        </>
      );
    } else if (status === 'pending') {
      body = (
        <>
          <h2>Approve this server on the controller</h2>
          <p className='leading-normal text-muted'>
            <b>{joining.controller_name}</b> at <span className='font-mono text-small'>{joining.controller_url}</span> received the request to add <b>{joining.name}</b>. Sign in there and approve it. Both
            screens must show the same codes.
          </p>
          <Codes node={info.code ?? ''} controller={joining.controller_code} controllerName={joining.controller_name} />
          <FormError>{joining.error}</FormError>
          <a className='btn btn-primary justify-center' href={joining.approve_url}>
            Continue on the controller <ArrowRight />
          </a>
          <div className='flex flex-wrap items-center gap-2.5 justify-between'>
            <span className='flex items-center gap-2 text-[13px] text-muted [&_svg]:size-4'>
              <Loader2 className='animate-spin' /> Waiting for approval...
            </span>
            <button type='button' className='btn btn-sm' onClick={startOver}>
              Cancel
            </button>
          </div>
        </>
      );
    } else {
      body = (
        <>
          <div className='flex items-start gap-3 [&>svg]:size-7 [&>svg]:flex-none [&>svg]:text-danger'>
            <XCircle />
            <div className='flex flex-col gap-2.5'>
              <h2>{status === 'rejected' ? 'The controller rejected this server' : 'The request expired'}</h2>
              <p className='leading-normal text-muted'>
                {status === 'rejected' ? 'An admin of the controller declined the request.' : 'Nobody approved the request within an hour.'} You can send a new request.
              </p>
            </div>
          </div>
          <button className='btn btn-primary justify-center' onClick={startOver}>
            Start over
          </button>
        </>
      );
    }
  } else if (mode === 'starting') {
    body = (
      <>
        <h2>Starting WarrenDNS…</h2>
        <p className='leading-normal text-muted'>This server is now the controller of a new cluster. You are taken to the sign-in page in a moment.</p>
        <span className='flex items-center gap-2 text-[13px] text-muted [&_svg]:size-4'>
          <Loader2 className='animate-spin' /> Starting services
        </span>
      </>
    );
  } else if (mode === 'controller') {
    body = (
      <form className='flex flex-col gap-3.5' onSubmit={submitController}>
        <h2>Create a new cluster</h2>
        <p className='leading-normal text-muted'>This server becomes the controller. It keeps the configuration, runs this web interface and sends every change to the nodes.</p>
        <FormError>{error}</FormError>
        <div className='flex min-w-0 flex-col gap-[5px] [&>label]:text-small [&>label]:font-semibold [&>label]:text-muted'>
          <label htmlFor='name'>Server name</label>
          <input id='name' className='input' value={name} onChange={(e) => setName(e.target.value)} required />
          <span className='text-xs text-faint'>Shown in the node list and the query log.</span>
        </div>
        <div className='flex min-w-0 flex-col gap-[5px] [&>label]:text-small [&>label]:font-semibold [&>label]:text-muted'>
          <label htmlFor='pw'>Password for the account admin</label>
          <input id='pw' className='input' type='password' autoComplete='new-password' autoFocus minLength={MIN_PASSWORD} value={password} onChange={(e) => setPassword(e.target.value)} required />
          <span className='text-xs text-faint'>At least {MIN_PASSWORD} characters. You can add more users later.</span>
        </div>
        <div className='flex min-w-0 flex-col gap-[5px] [&>label]:text-small [&>label]:font-semibold [&>label]:text-muted'>
          <label htmlFor='pw2'>Repeat the password</label>
          <input id='pw2' className='input' type='password' autoComplete='new-password' value={password2} onChange={(e) => setPassword2(e.target.value)} required />
        </div>
        <div className='flex flex-wrap items-center gap-2.5 justify-between'>
          <button
            type='button'
            className='btn'
            onClick={() => {
              setMode('choose');
              setError('');
            }}
          >
            <ArrowLeft /> Back
          </button>
          <button className='btn btn-primary' disabled={busy || !name || password.length < MIN_PASSWORD}>
            {busy ? 'Creating…' : 'Create cluster'}
          </button>
        </div>
      </form>
    );
  } else if (mode === 'node') {
    body = (
      <form className='flex flex-col gap-3.5' onSubmit={submitNode}>
        <h2>Join an existing cluster</h2>
        <p className='leading-normal text-muted'>This server becomes a node. It answers DNS with the configuration of the controller and reports its statistics there.</p>
        <FormError>{error}</FormError>
        <div className='flex min-w-0 flex-col gap-[5px] [&>label]:text-small [&>label]:font-semibold [&>label]:text-muted'>
          <label htmlFor='name'>Server name</label>
          <input id='name' className='input' value={name} onChange={(e) => setName(e.target.value)} required />
          <span className='text-xs text-faint'>The controller lists the node under this name.</span>
        </div>
        <div className='flex min-w-0 flex-col gap-[5px] [&>label]:text-small [&>label]:font-semibold [&>label]:text-muted'>
          <label htmlFor='controller'>Address of the controller</label>
          <input id='controller' className='input' autoFocus placeholder='https://192.168.1.10:8443' value={controller} onChange={(e) => setController(e.target.value)} required />
          <span className='text-xs text-faint'>The address you open the controller's web interface with.</span>
        </div>
        <div className='flex flex-wrap items-center gap-2.5 justify-between'>
          <button
            type='button'
            className='btn'
            onClick={() => {
              setMode('choose');
              setError('');
            }}
          >
            <ArrowLeft /> Back
          </button>
          <button className='btn btn-primary' disabled={busy || !name || !controller}>
            {busy ? 'Contacting the controller…' : 'Connect'}
          </button>
        </div>
      </form>
    );
  } else {
    body = (
      <>
        <h2>Set up this server</h2>
        <p className='leading-normal text-muted'>WarrenDNS is not configured yet. What should this server be?</p>
        <div className='grid gap-3'>
          <button
            className='flex cursor-pointer items-start gap-3.5 rounded-lg border border-line bg-surface p-4 text-left leading-[1.45] hover:border-primary hover:bg-primary-soft focus-visible:border-primary focus-visible:bg-primary-soft focus-visible:outline-none [&>svg]:mt-px [&>svg]:size-[22px] [&>svg]:flex-none [&>svg]:text-primary [&_b]:mb-[3px] [&_b]:block [&_span]:text-[13px] [&_span]:text-muted'
            onClick={() => setMode('controller')}
          >
            <Server />
            <div>
              <b>Create a new cluster</b>
              <span>This server becomes the controller. It holds the configuration and runs the web interface.</span>
            </div>
          </button>
          <button
            className='flex cursor-pointer items-start gap-3.5 rounded-lg border border-line bg-surface p-4 text-left leading-[1.45] hover:border-primary hover:bg-primary-soft focus-visible:border-primary focus-visible:bg-primary-soft focus-visible:outline-none [&>svg]:mt-px [&>svg]:size-[22px] [&>svg]:flex-none [&>svg]:text-primary [&_b]:mb-[3px] [&_b]:block [&_span]:text-[13px] [&_span]:text-muted'
            onClick={() => setMode('node')}
          >
            <Network />
            <div>
              <b>Join an existing cluster</b>
              <span>This server becomes a node and answers DNS with the configuration of a controller.</span>
            </div>
          </button>
        </div>
        <p className='text-small text-muted m-0'>
          This server identifies itself with its own certificate, code <span className='font-mono text-small'>{info.code}</span>.
        </p>
      </>
    );
  }

  return (
    <div className='grid min-h-screen place-items-center bg-bg p-5'>
      <div className='w-[560px] max-w-full'>
        <div className={`${brandClass} mb-[18px] justify-center text-[22px]`}>
          <Logo size={34} /> WarrenDNS
        </div>
        <div className='rounded-lg border border-line bg-surface shadow-card'>
          <div className='flex flex-col gap-3.5 p-7'>{body}</div>
        </div>
      </div>
    </div>
  );
}
