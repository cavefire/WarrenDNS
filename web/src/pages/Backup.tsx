import { useState } from 'react';
import { Download, Upload } from 'lucide-react';
import { api, download } from '../api';
import { Card, Confirm, FileButton, Notice, PageHead, errMsg, useCan, useToast } from '../components/ui';

export default function Backup() {
  const admin = useCan('cluster_admin');
  const toast = useToast();
  const [pending, setPending] = useState<{ name: string; data: unknown } | null>(null);

  return (
    <div className='mx-auto flex w-full max-w-310 flex-col gap-5'>
      <PageHead
        title='Backup & restore'
        sub='The backup holds the complete replicated configuration: zones, records, forwarders, upstreams, lists, rules and settings. Users, API tokens and secrets are not included.'
      />
      <Card
        title='Export configuration'
        sub='Download one JSON file. A new controller restored from it answers exactly like the old one.'
        actions={
          admin && (
            <button className='btn' onClick={() => download('/api/backup', 'warrendns-backup.json').catch((e) => toast(errMsg(e), true))}>
              <Download /> Download backup
            </button>
          )
        }
      >
        {!admin && <p className='px-5 py-4 text-[13px] leading-[1.45] text-muted'>Downloading and restoring a backup needs the Cluster admin permission.</p>}
      </Card>
      {admin && (
        <Card
          title='Restore configuration'
          sub='Replaces the entire configuration on every node with the contents of a backup file.'
          actions={
            <FileButton
              className='btn btn-danger'
              accept='.json,application/json'
              onFile={async (f) => {
                try {
                  setPending({ name: f.name, data: JSON.parse(await f.text()) });
                } catch {
                  toast('This file is not valid JSON', true);
                }
              }}
            >
              <Upload /> Choose backup file
            </FileButton>
          }
        >
          <div className='p-5'>
            <Notice>Nodes rebuild themselves from the controller automatically; restoring is only needed for the controller.</Notice>
          </div>
        </Card>
      )}
      {pending && (
        <Confirm
          title='Restore configuration?'
          confirmLabel='Restore'
          onClose={() => setPending(null)}
          onConfirm={async () => {
            try {
              const r = await api.post<{ version: number }>('/api/restore', pending.data);
              toast(`Restored ${pending.name} as configuration version ${r.version}`);
            } catch (e) {
              toast(errMsg(e), true);
            }
          }}
        >
          All current zones, records, rules and settings are replaced by the contents of <b>{pending.name}</b> on every node.
        </Confirm>
      )}
    </div>
  );
}
