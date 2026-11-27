import { useEffect, useState, type ReactNode } from 'react';
import { Button, Input, LinkButton, Loader } from '@cloudflare/kumo';
import { ArrowLeftIcon, ArrowRightIcon, CaretRightIcon, CheckCircleIcon, HardDrivesIcon, NetworkIcon, XCircleIcon } from '@phosphor-icons/react';
import { api, MIN_PASSWORD, type Joining, type SetupInfo } from '../api';
import { FormError, errMsg } from '../components/ui';
import { AuthShell, AuthTitle } from './Login';

type Mode = 'choose' | 'controller' | 'node' | 'starting';

function Codes({ node, controller, controllerName }: { node: string; controller: string; controllerName: string }) {
  return (
    <div className='grid grid-cols-2 gap-3 max-sm:grid-cols-1'>
      <div className='min-w-0 rounded-lg bg-kumo-elevated px-3.5 py-3 ring ring-kumo-line'>
        <div className='text-sm font-medium text-kumo-subtle'>This server</div>
        <div className='mt-1 font-mono text-xl font-semibold tracking-[.04em] whitespace-nowrap'>{node}</div>
      </div>
      <div className='min-w-0 rounded-lg bg-kumo-elevated px-3.5 py-3 ring ring-kumo-line'>
        <div className='text-sm font-medium text-kumo-subtle'>Controller</div>
        <div className='mt-1 font-mono text-xl font-semibold tracking-[.04em] whitespace-nowrap'>{controller}</div>
        <div className='mt-0.5 truncate text-xs text-kumo-subtle' title={controllerName}>
          {controllerName}
        </div>
      </div>
    </div>
  );
}

function Outcome({ icon, title, children }: { icon: ReactNode; title: ReactNode; children: ReactNode }) {
  return (
    <div className='flex items-start gap-3'>
      <span className='flex-none pt-0.5'>{icon}</span>
      <div className='flex min-w-0 flex-col gap-1.5'>
        <h1 className='text-xl font-semibold text-kumo-default'>{title}</h1>
        <p className='leading-normal text-kumo-subtle'>{children}</p>
      </div>
    </div>
  );
}

function Choice({ icon, title, children, onClick }: { icon: ReactNode; title: string; children: ReactNode; onClick: () => void }) {
  return (
    <button
      type='button'
      className='group flex w-full cursor-pointer items-start gap-3.5 rounded-lg bg-kumo-base p-4 text-left ring ring-kumo-line transition-colors hover:bg-kumo-tint hover:ring-kumo-fill focus-visible:ring-2 focus-visible:ring-kumo-brand focus-visible:outline-none'
      onClick={onClick}
    >
      <span className='grid size-9 flex-none place-items-center rounded-md bg-kumo-info-tint text-kumo-link'>{icon}</span>
      <span className='flex min-w-0 flex-1 flex-col gap-0.5'>
        <span className='font-medium text-kumo-default'>{title}</span>
        <span className='text-sm text-kumo-subtle'>{children}</span>
      </span>
      <CaretRightIcon size={16} className='mt-2.5 flex-none text-kumo-subtle group-hover:text-kumo-default' />
    </button>
  );
}

function Waiting({ children }: { children: ReactNode }) {
  return (
    <span className='flex items-center gap-2 text-sm text-kumo-subtle'>
      <Loader size='sm' /> {children}
    </span>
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
  const [mismatch, setMismatch] = useState(false);
  const [busy, setBusy] = useState(false);

  // poll until the real server is up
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
    setMismatch(password !== password2);
    if (password !== password2) return;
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

  const back = () => {
    setMode('choose');
    setError('');
    setMismatch(false);
  };
  const onText = (set: (v: string) => void) => (e: React.ChangeEvent<HTMLInputElement>) => set(e.target.value);

  let body: React.ReactNode;
  if (joining) {
    const status = joined ? 'approved' : joining.status;
    if (status === 'approved') {
      body = (
        <>
          <Outcome icon={<CheckCircleIcon size={28} weight='fill' className='text-kumo-success' />} title={`${joining.name} joined the cluster`}>
            It downloads the configuration from <b className='font-semibold text-kumo-default'>{joining.controller_name}</b> and answers DNS within a few seconds. This server has no interface of its own: you
            manage it on the controller.
          </Outcome>
          <LinkButton href={`${joining.controller_url}/nodes`} variant='primary' className='w-full justify-center'>
            Open the controller <ArrowRightIcon />
          </LinkButton>
        </>
      );
    } else if (status === 'pending') {
      body = (
        <>
          <AuthTitle
            title='Approve this server on the controller'
            sub={
              <>
                <b className='font-semibold text-kumo-default'>{joining.controller_name}</b> at <span className='font-mono text-sm break-all'>{joining.controller_url}</span> received the request to add{' '}
                <b className='font-semibold whitespace-nowrap text-kumo-default'>{joining.name}</b>. Sign in there and approve it. Both screens must show the same codes.
              </>
            }
          />
          <Codes node={info.code ?? ''} controller={joining.controller_code} controllerName={joining.controller_name} />
          <FormError>{joining.error}</FormError>
          <LinkButton href={joining.approve_url} variant='primary' className='w-full justify-center'>
            Continue on the controller <ArrowRightIcon />
          </LinkButton>
          <div className='flex flex-wrap items-center justify-between gap-2.5'>
            <Waiting>Waiting for approval…</Waiting>
            <Button size='sm' onClick={startOver}>
              Cancel
            </Button>
          </div>
        </>
      );
    } else {
      body = (
        <>
          <Outcome icon={<XCircleIcon size={28} weight='fill' className='text-kumo-danger' />} title={status === 'rejected' ? 'The controller rejected this server' : 'The request expired'}>
            {status === 'rejected' ? 'An admin of the controller declined the request.' : 'Nobody approved the request within an hour.'} You can send a new request.
          </Outcome>
          <Button variant='primary' className='w-full justify-center' onClick={startOver}>
            Start over
          </Button>
        </>
      );
    }
  } else if (mode === 'starting') {
    body = (
      <>
        <AuthTitle title='Starting WarrenDNS…' sub='This server is now the controller of a new cluster. You are taken to the sign-in page in a moment.' />
        <Waiting>Starting services</Waiting>
      </>
    );
  } else if (mode === 'controller') {
    body = (
      <form className='flex flex-col gap-4' onSubmit={submitController}>
        <AuthTitle title='Create a new cluster' sub='This server becomes the controller. It keeps the configuration, runs this web interface and sends every change to the nodes.' />
        <FormError id='setup-error'>{error}</FormError>
        <Input id='name' label='Server name' description='Shown in the node list and the query log.' value={name} onChange={onText(setName)} required />
        <Input
          id='pw'
          label='Password for the account admin'
          description={`At least ${MIN_PASSWORD} characters. You can add more users later.`}
          type='password'
          autoComplete='new-password'
          autoFocus
          minLength={MIN_PASSWORD}
          value={password}
          onChange={onText(setPassword)}
          required
        />
        <Input
          id='pw2'
          label='Repeat the password'
          type='password'
          autoComplete='new-password'
          value={password2}
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
            setPassword2(e.target.value);
            setMismatch(false);
          }}
          error={mismatch ? 'The passwords do not match.' : undefined}
          aria-invalid={mismatch || undefined}
          required
        />
        <div className='flex flex-wrap items-center justify-between gap-2.5 pt-1'>
          <Button icon={<ArrowLeftIcon />} onClick={back}>
            Back
          </Button>
          <Button type='submit' variant='primary' loading={busy} disabled={!name || password.length < MIN_PASSWORD}>
            Create cluster
          </Button>
        </div>
      </form>
    );
  } else if (mode === 'node') {
    body = (
      <form className='flex flex-col gap-4' onSubmit={submitNode}>
        <AuthTitle title='Join an existing cluster' sub='This server becomes a node. It answers DNS with the configuration of the controller and reports its statistics there.' />
        <FormError id='setup-error'>{error}</FormError>
        <Input id='name' label='Server name' description='The controller lists the node under this name.' value={name} onChange={onText(setName)} required />
        <Input
          id='controller'
          label='Address of the controller'
          description="The address you open the controller's web interface with."
          autoFocus
          placeholder='https://192.168.1.10:8443'
          value={controller}
          onChange={onText(setController)}
          required
        />
        <div className='flex flex-wrap items-center justify-between gap-2.5 pt-1'>
          <Button icon={<ArrowLeftIcon />} onClick={back}>
            Back
          </Button>
          <Button type='submit' variant='primary' loading={busy} disabled={!name || !controller}>
            Connect
          </Button>
        </div>
      </form>
    );
  } else {
    body = (
      <>
        <AuthTitle title='Set up this server' sub='WarrenDNS is not configured yet. What should this server be?' />
        <div className='grid gap-3'>
          <Choice icon={<HardDrivesIcon size={20} />} title='Create a new cluster' onClick={() => setMode('controller')}>
            This server becomes the controller. It holds the configuration and runs the web interface.
          </Choice>
          <Choice icon={<NetworkIcon size={20} />} title='Join an existing cluster' onClick={() => setMode('node')}>
            This server becomes a node and answers DNS with the configuration of a controller.
          </Choice>
        </div>
        <p className='text-sm text-kumo-subtle'>
          This server identifies itself with its own certificate, code <span className='font-mono text-kumo-default'>{info.code}</span>.
        </p>
      </>
    );
  }

  return (
    <AuthShell wide docs='setup-wizard'>
      {body}
    </AuthShell>
  );
}
