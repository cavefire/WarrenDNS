import { ListChecks } from 'lucide-react';
import type { Rule } from '../api';
import { CrudCard } from '../components/Crud';
import { Field, PageHead, Toggle } from '../components/ui';

export default function Rules() {
  return (
    <div className='mx-auto flex w-full max-w-[1240px] flex-col gap-5'>
      <PageHead title='Allow & block rules' sub='Your own rules. Allow rules win over everything else, then your block rules, then the subscribed lists.' />
      <CrudCard<Rule>
        path='/api/rules'
        title='Rules'
        addLabel='Add rule'
        label={(r) => `${r.action === 'allow' ? 'Allow' : 'Block'} rule${r.pattern ? ` for ${r.pattern.replace(/^\|/, '')}` : ''}`}
        blank={() => ({ id: '', action: 'block', pattern: '', enabled: true, comment: '' })}
        toggle={{ get: (r) => r.enabled, set: (r, v) => ({ ...r, enabled: v }) }}
        emptyIcon={<ListChecks />}
        emptyText={<p>Allow a domain that a list blocks by mistake, or block one that no list covers.</p>}
        columns={[
          { label: 'Action', width: 100, render: (r) => (r.action === 'allow' ? <span className='badge ok'>Allow</span> : <span className='badge danger'>Block</span>) },
          {
            label: 'Pattern',
            render: (r) =>
              r.pattern.startsWith('|') ? (
                <>
                  <span className='font-mono text-small'>{r.pattern.slice(1)}</span> <span className='text-faint text-small'>exact name only</span>
                </>
              ) : (
                <>
                  <span className='font-mono text-small'>{r.pattern}</span> <span className='text-faint text-small'>and subdomains</span>
                </>
              ),
          },
          { label: 'Comment', render: (r) => <span className='text-muted'>{r.comment}</span> },
        ]}
        form={(r, set) => {
          const exact = r.pattern.startsWith('|');
          const domain = r.pattern.replace(/^\|/, '');
          return (
            <>
              <Field label='Action'>
                <select className='input' value={r.action} onChange={(e) => set({ action: e.target.value as Rule['action'] })}>
                  <option value='block'>Block</option>
                  <option value='allow'>Allow</option>
                </select>
              </Field>
              <Field label='Domain'>
                <input className='input' autoFocus placeholder='ads.example.com' value={domain} onChange={(e) => set({ pattern: (exact ? '|' : '') + e.target.value })} />
              </Field>
              <Toggle checked={!exact} onChange={(v) => set({ pattern: (v ? '' : '|') + domain })} label='Include all subdomains' />
              <Field label='Comment'>
                <input className='input' value={r.comment} onChange={(e) => set({ comment: e.target.value })} />
              </Field>
              <Toggle checked={r.enabled} onChange={(v) => set({ enabled: v })} label='Enabled' />
            </>
          );
        }}
      />
    </div>
  );
}
