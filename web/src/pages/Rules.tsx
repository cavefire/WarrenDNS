import { Badge, Select } from '@cloudflare/kumo';
import { ListChecksIcon } from '@phosphor-icons/react';
import type { Rule } from '../api';
import { CrudCard } from '../components/Crud';
import { Dash, Field, Page, Toggle, fromStart } from '../components/ui';

export default function Rules() {
  return (
    <Page title='Allow & block rules' sub='Your own rules. Allow rules win over everything else, then your block rules, then the subscribed lists.' docs='guides/filtering'>
      <CrudCard<Rule>
        valid={(r) => !!r.pattern.trim()}
        path='/api/rules'
        title='Rules'
        addLabel='Add rule'
        label={(r) => `${r.action === 'allow' ? 'Allow' : 'Block'} rule${r.pattern ? ` for ${r.pattern.replace(/^\|/, '')}` : ''}`}
        blank={() => ({ id: '', action: 'block', pattern: '', enabled: true, comment: '' })}
        toggle={{ get: (r) => r.enabled, set: (r, v) => ({ ...r, enabled: v }) }}
        emptyIcon={<ListChecksIcon />}
        emptyText={<p>Allow a domain that a list blocks by mistake, or block one that no list covers.</p>}
        columns={[
          { label: 'Action', width: 100, render: (r) => (r.action === 'allow' ? <Badge variant='success'>Allow</Badge> : <Badge variant='error'>Block</Badge>) },
          {
            label: 'Pattern',
            render: (r) =>
              r.pattern.startsWith('|') ? (
                <>
                  <span className='font-mono text-sm'>{r.pattern.slice(1)}</span> <span className='text-sm text-kumo-subtle'>exact name only</span>
                </>
              ) : (
                <>
                  <span className='font-mono text-sm'>{r.pattern}</span> <span className='text-sm text-kumo-subtle'>and subdomains</span>
                </>
              ),
          },
          { label: 'Comment', render: (r) => (r.comment ? <span className='text-kumo-subtle'>{r.comment}</span> : <Dash />) },
        ]}
        form={(r, set) => {
          const exact = r.pattern.startsWith('|');
          const domain = r.pattern.replace(/^\|/, '');
          return (
            <>
              <Select
                label='Action'
                className='w-full'
                value={r.action}
                onValueChange={(v: string | null) => v && set({ action: v as Rule['action'] })}
                items={[
                  { value: 'block', label: 'Block' },
                  { value: 'allow', label: 'Allow' },
                ]}
              />
              <Field label='Domain'>
                <input className='input' autoFocus ref={fromStart} placeholder='ads.example.com' value={domain} onChange={(e) => set({ pattern: (exact ? '|' : '') + e.target.value })} />
              </Field>
              <Toggle checked={!exact} onChange={(v) => set({ pattern: (v ? '' : '|') + domain })} label='Include all subdomains' />
              <Field label='Comment' optional>
                <input className='input' value={r.comment} onChange={(e) => set({ comment: e.target.value })} />
              </Field>
              <Toggle checked={r.enabled} onChange={(v) => set({ enabled: v })} label='Enabled' />
            </>
          );
        }}
      />
    </Page>
  );
}
