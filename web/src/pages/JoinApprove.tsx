import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Badge, Button, LinkButton } from '@cloudflare/kumo';
import { CheckCircleIcon, CopyIcon, HardDrivesIcon, XCircleIcon } from '@phosphor-icons/react';
import { api, revokeAtCaMessage, timeAgo, type JoinRequest, type RevokeAtCa } from '../api';
import { Card, Empty, Loading, Notice, Page, TableBox, errMsg, useCan, useLoad, useToast } from '../components/ui';

interface JoinInfo {
  request: JoinRequest;
  controller_name: string;
  controller_code: string;
}

const SUB = 'A server asks to join this cluster. Once approved it receives the complete configuration and answers DNS.';
const DOCS = 'clustering';

function CodeBox({ label, code, name }: { label: string; code: string; name: string }) {
  return (
    <div className='min-w-0 rounded-lg bg-kumo-recessed px-4 py-3 ring ring-kumo-hairline'>
      <div className='text-sm font-medium text-kumo-subtle'>{label}</div>
      <div className='mt-1 font-mono text-3xl font-semibold tracking-[.06em] whitespace-nowrap text-kumo-strong'>{code}</div>
      <div className='mt-1 text-sm text-kumo-subtle wrap-anywhere'>{name}</div>
    </div>
  );
}

function StatusBadge({ status }: { status: JoinRequest['status'] }) {
  if (status === 'pending')
    return (
      <Badge variant='warning' appearance='dot'>
        Waiting for approval
      </Badge>
    );
  if (status === 'approved')
    return (
      <Badge variant='success' appearance='dot'>
        Approved
      </Badge>
    );
  return (
    <Badge variant='error' appearance='dot'>
      Rejected
    </Badge>
  );
}

export default function JoinApprove() {
  const { id = '' } = useParams();
  const admin = useCan('cluster_admin');
  const toast = useToast();
  const { data, error, reload } = useLoad(() => api.get<JoinInfo>(`/api/nodes/join/${encodeURIComponent(id)}`), [id]);
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null);

  if (error) {
    return (
      <Page title='Join request' docs={DOCS}>
        <TableBox className='max-w-205'>
          <Empty icon={<HardDrivesIcon />} title='This join request does not exist or has expired'>
            <p>
              Start the setup on the new server again, or check the <Link to='/nodes'>node list</Link>.
            </p>
          </Empty>
        </TableBox>
      </Page>
    );
  }
  if (!data)
    return (
      <Page title='Join request' sub={SUB} docs={DOCS}>
        <Loading />
      </Page>
    );
  const r = data.request;

  const decide = async (approve: boolean) => {
    setBusy(approve ? 'approve' : 'reject');
    try {
      const res = await api.post<JoinRequest & { revoke_at_ca?: RevokeAtCa[]; warnings?: string[] }>(`/api/nodes/join/${encodeURIComponent(id)}/${approve ? 'approve' : 'reject'}`);
      for (const c of res?.revoke_at_ca ?? []) toast(revokeAtCaMessage(res.name, c), true);
      for (const w of res?.warnings ?? []) toast(w, true);
      toast(approve ? 'Node approved' : 'Request rejected');
      reload();
    } catch (e) {
      toast(errMsg(e), true);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Page title='Join request' sub={SUB} docs={DOCS}>
      <Card
        title={r.name}
        sub={
          <>
            Requested {timeAgo(r.requested_at)} from <span className='font-mono text-sm text-kumo-default'>{r.address}</span>
          </>
        }
        actions={<StatusBadge status={r.status} />}
        footer={
          r.status === 'pending' && admin ? (
            <>
              <Button variant='secondary-destructive' loading={busy === 'reject'} disabled={busy !== null} onClick={() => decide(false)}>
                Reject
              </Button>
              <Button variant='primary' loading={busy === 'approve'} disabled={busy !== null} onClick={() => decide(true)}>
                Approve node
              </Button>
            </>
          ) : (
            <LinkButton href='/nodes' variant='secondary'>
              Go to nodes
            </LinkButton>
          )
        }
      >
        {r.status === 'pending' && (
          <>
            <div className='grid grid-cols-2 gap-3 max-sm:grid-cols-1'>
              <CodeBox label='New node' code={r.code} name={r.name} />
              <CodeBox label='This controller' code={data.controller_code} name={data.controller_name} />
            </div>
            {r.replaces && (
              <Notice warn>
                <b className='font-medium'>{r.replaces}</b> is already a member with another certificate. Approving replaces it: the old server is no longer admitted and its TLS certificate is removed and
                revoked. Approve only if {r.replaces} was reinstalled.
              </Notice>
            )}
            <Notice warn>
              Compare both codes with the screen of the new server. Approve only if they match: different codes mean the request did not come from that server, or it did not reach this controller directly.
            </Notice>
            <div className='flex min-w-0 flex-col gap-2'>
              <span className='text-base font-medium'>Certificate</span>
              <div className='flex items-start gap-2 rounded-lg bg-kumo-base py-1.5 pr-1.5 pl-3 ring ring-kumo-line'>
                <span className='min-w-0 flex-1 py-1 font-mono text-sm wrap-anywhere'>{r.fingerprint}</span>
                <Button
                  variant='ghost'
                  size='sm'
                  shape='square'
                  icon={<CopyIcon />}
                  aria-label='Copy certificate fingerprint'
                  title='Copy fingerprint'
                  onClick={() =>
                    navigator.clipboard.writeText(r.fingerprint).then(
                      () => toast('Fingerprint copied'),
                      () => toast("Couldn't copy, select the fingerprint and copy it by hand", true)
                    )
                  }
                />
              </div>
              <span className='text-sm text-kumo-subtle'>SHA-256 fingerprint of the certificate the new server presented.</span>
            </div>
          </>
        )}
        {r.status === 'approved' && (
          <div className='flex items-start gap-3'>
            <CheckCircleIcon size={28} weight='fill' className='flex-none text-kumo-success' />
            <div className='flex flex-col gap-1.5'>
              <b className='font-medium'>{r.name} is a member of the cluster.</b>
              <span className='text-kumo-subtle'>It finishes its setup by itself and appears in the node list within a few seconds.</span>
            </div>
          </div>
        )}
        {r.status === 'rejected' && (
          <div className='flex items-start gap-3'>
            <XCircleIcon size={28} weight='fill' className='flex-none text-kumo-danger' />
            <div className='flex flex-col gap-1.5'>
              <b className='font-medium'>Request rejected.</b>
              <span className='text-kumo-subtle'>The server is not admitted. It can send a new request.</span>
            </div>
          </div>
        )}
        {r.status === 'pending' && !admin && <Notice>Approving nodes needs the Cluster admin permission.</Notice>}
      </Card>
    </Page>
  );
}
