import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { CircleCheck, CircleX, Server } from 'lucide-react';
import { api, revokeAtCaMessage, timeAgo, type JoinRequest, type RevokeAtCa } from '../api';
import { Card, Empty, Loading, Notice, PageHead, errMsg, useCan, useLoad, useToast } from '../components/ui';

interface JoinInfo {
  request: JoinRequest;
  controller_name: string;
  controller_code: string;
}

// new nodes send the browser here
export default function JoinApprove() {
  const { id = '' } = useParams();
  const admin = useCan('cluster_admin');
  const toast = useToast();
  const { data, error, reload } = useLoad(() => api.get<JoinInfo>(`/api/nodes/join/${encodeURIComponent(id)}`), [id]);
  const [busy, setBusy] = useState(false);

  if (error) {
    return (
      <div className='mx-auto flex w-full max-w-310 flex-col gap-5'>
        <PageHead title='Join request' />
        <div className='rounded-lg border border-line bg-surface shadow-card'>
          <Empty icon={<Server />} title='This join request does not exist or has expired'>
            <p className='text-muted'>
              Start the setup on the new server again, or check the <Link to='/nodes'>node list</Link>.
            </p>
          </Empty>
        </div>
      </div>
    );
  }
  if (!data) return <Loading />;
  const r = data.request;

  const decide = async (approve: boolean) => {
    setBusy(true);
    try {
      const res = await api.post<JoinRequest & { revoke_at_ca?: RevokeAtCa[]; warnings?: string[] }>(`/api/nodes/join/${encodeURIComponent(id)}/${approve ? 'approve' : 'reject'}`);
      for (const c of res?.revoke_at_ca ?? []) toast(revokeAtCaMessage(res.name, c), true);
      for (const w of res?.warnings ?? []) toast(w, true);
      toast(approve ? 'Node approved' : 'Request rejected');
      reload();
    } catch (e) {
      toast(errMsg(e), true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className='mx-auto flex w-full max-w-310 flex-col gap-5'>
      <PageHead title='Join request' sub='A server asks to join this cluster. Once approved it receives the complete configuration and answers DNS.' />
      <div className='max-w-170'>
        <Card
          title={r.name}
          sub={
            <>
              Requested {timeAgo(r.requested_at)} from <span className='font-mono text-small'>{r.address}</span>
            </>
          }
          actions={
            <>
              {r.status === 'pending' && <span className='badge warn'>Waiting for approval</span>}
              {r.status === 'approved' && <span className='badge ok'>Approved</span>}
              {r.status === 'rejected' && <span className='badge danger'>Rejected</span>}
            </>
          }
        >
          <div className='p-5 flex flex-col gap-4'>
            {r.status === 'pending' && (
              <>
                <div className='grid grid-cols-2 gap-3 max-sm:grid-cols-1'>
                  <div className='min-w-0 rounded-lg border border-line bg-surface-2 px-3.5 py-3'>
                    <div className='text-xs font-semibold text-muted'>New node</div>
                    <div className='mt-1 font-mono text-xl font-bold tracking-[.04em] whitespace-nowrap'>{r.code}</div>
                    <div className='mt-0.5 truncate text-xs text-faint'>{r.name}</div>
                  </div>
                  <div className='min-w-0 rounded-lg border border-line bg-surface-2 px-3.5 py-3'>
                    <div className='text-xs font-semibold text-muted'>This controller</div>
                    <div className='mt-1 font-mono text-xl font-bold tracking-[.04em] whitespace-nowrap'>{data.controller_code}</div>
                    <div className='mt-0.5 truncate text-xs text-faint'>{data.controller_name}</div>
                  </div>
                </div>
                {r.replaces && (
                  <Notice warn>
                    <b>{r.replaces}</b> is already a member with another certificate. Approving replaces it: the old server is no longer admitted and its TLS certificate is removed and revoked. Approve only if{' '}
                    {r.replaces} was reinstalled.
                  </Notice>
                )}
                <Notice warn>
                  Compare both codes with the screen of the new server. Approve only if they match: different codes mean the request did not come from that server, or it did not reach this controller directly.
                </Notice>
                <dl className='grid grid-cols-[130px_1fr] gap-x-4 gap-y-2 text-[13.5px] [&_dt]:font-semibold [&_dt]:text-muted [&_dd]:min-w-0 [&_dd]:wrap-anywhere'>
                  <dt>Certificate</dt>
                  <dd className='font-mono text-small'>{r.fingerprint}</dd>
                </dl>
              </>
            )}
            {r.status === 'approved' && (
              <div className='flex items-start gap-3 [&>svg]:size-7 [&>svg]:flex-none [&>svg]:text-ok'>
                <CircleCheck />
                <div className='flex flex-col gap-2.5'>
                  <b>{r.name} is a member of the cluster.</b>
                  <span className='text-muted'>It finishes its setup by itself and appears in the node list within a few seconds.</span>
                </div>
              </div>
            )}
            {r.status === 'rejected' && (
              <div className='flex items-start gap-3 [&>svg]:size-7 [&>svg]:flex-none [&>svg]:text-danger'>
                <CircleX />
                <div className='flex flex-col gap-2.5'>
                  <b>Request rejected.</b>
                  <span className='text-muted'>The server is not admitted. It can send a new request.</span>
                </div>
              </div>
            )}
            {r.status === 'pending' && !admin && <Notice>Approving nodes needs the Cluster admin permission.</Notice>}
          </div>
          <div className='flex items-center justify-end gap-2 rounded-b-lg border-t border-line-soft bg-surface-2 px-5 py-3'>
            {r.status === 'pending' && admin ? (
              <>
                <button className='btn btn-danger' disabled={busy} onClick={() => decide(false)}>
                  Reject
                </button>
                <button className='btn btn-primary' disabled={busy} onClick={() => decide(true)}>
                  Approve node
                </button>
              </>
            ) : (
              <Link className='btn' to='/nodes'>
                Go to nodes
              </Link>
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}
