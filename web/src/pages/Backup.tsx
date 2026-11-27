import { useState } from 'react';
import { Button } from '@cloudflare/kumo';
import { DownloadSimpleIcon, UploadSimpleIcon } from '@phosphor-icons/react';
import { api, download } from '../api';
import { Card, Confirm, FileButton, Notice, Page, errMsg, useCan, useToast } from '../components/ui';

export default function Backup() {
  const admin = useCan('cluster_admin');
  const toast = useToast();
  const [pending, setPending] = useState<{ name: string; data: unknown } | null>(null);

  return (
    <Page
      title='Backup & restore'
      sub='The backup holds the complete replicated configuration: zones, records, forwarders, upstreams, lists, rules and settings. Users, API tokens and secrets are not included.'
      docs='backup-and-restore'
    >
      <Card
        title='Export configuration'
        sub='Download one JSON file. A new controller restored from it answers exactly like the old one.'
        footer={
          admin && (
            <Button icon={<DownloadSimpleIcon />} onClick={() => download('/api/backup', 'warrendns-backup.json').catch((e) => toast(errMsg(e), true))}>
              Download backup
            </Button>
          )
        }
      >
        {!admin && <Notice>Downloading and restoring a backup needs the Cluster admin permission.</Notice>}
      </Card>
      {admin && (
        <Card
          title='Restore configuration'
          sub='Replaces the entire configuration on every node with the contents of a backup file.'
          footer={
            <FileButton
              icon={<UploadSimpleIcon />}
              accept='.json,application/json'
              onFile={async (f) => {
                try {
                  setPending({ name: f.name, data: JSON.parse(await f.text()) });
                } catch {
                  toast('This file is not valid JSON', true);
                }
              }}
            >
              Choose backup file
            </FileButton>
          }
        >
          <Notice>Nodes rebuild themselves from the controller automatically; restoring is only needed for the controller.</Notice>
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
          All current zones, records, rules and settings are replaced by the contents of <b className='font-medium text-kumo-default'>{pending.name}</b> on every node.
        </Confirm>
      )}
    </Page>
  );
}
