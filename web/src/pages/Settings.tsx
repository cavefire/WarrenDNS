import { useId, useState, type ReactNode } from 'react';
import { Collapsible, Select } from '@cloudflare/kumo';
import { CaretDownIcon, CaretRightIcon } from '@phosphor-icons/react';
import { api, DOCS_URL, timeAgo, type Settings, type TelemetryInfo } from '../api';
import { PrivacyPolicy } from '../components/PrivacyPolicy';
import { Card, errMsg, LoadState, Modal, Page, ReadOnlyNotice, SaveFooter, Toggle, useCan, useLoad, useToast, wholeNumber } from '../components/ui';

function Row({ label, help, children }: { label: string; help: ReactNode; children: ReactNode | ((labelId: string, helpId: string) => ReactNode) }) {
  const id = useId();
  return (
    <div className='grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-start gap-6 border-t border-kumo-fill p-4 first:border-t-0 max-md:grid-cols-1 max-md:gap-3'>
      <div>
        <div className='font-semibold' id={`${id}-label`}>
          {label}
        </div>
        <div className='mt-1 text-sm text-kumo-subtle' id={`${id}-help`}>
          {help}
        </div>
      </div>
      <div role='group' aria-labelledby={`${id}-label`} aria-describedby={`${id}-help`}>
        {typeof children === 'function' ? children(`${id}-label`, `${id}-help`) : children}
      </div>
    </div>
  );
}

function WhatIsSent({ events }: { events: unknown[] }) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible.Root open={open} onOpenChange={setOpen}>
      <Collapsible.Trigger className='flex cursor-pointer items-center gap-1.5 font-medium'>
        {open ? <CaretDownIcon size={14} /> : <CaretRightIcon size={14} />}
        Show what is sent
      </Collapsible.Trigger>
      <Collapsible.Panel>
        <pre className='mt-3 max-h-80 overflow-auto rounded-lg bg-kumo-elevated p-3.5 font-mono text-xs whitespace-pre ring ring-kumo-hairline'>{JSON.stringify(events, null, 2)}</pre>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}

const U32 = 4_294_967_295;
// 2^31 - 1, RFC 2181
const MAX_TTL = 2_147_483_647;
// no max for blocked_ttl on purpose, the e2e test relies on the server error
const NUMBERS = {
  rate_limit_qps: { min: 0, max: U32, unit: 'queries per second' },
  rate_limit_burst: { min: 0, max: U32, unit: 'queries' },
  blocked_ttl: { min: 0, max: Number.MAX_SAFE_INTEGER, shown: U32, unit: 'seconds' },
  blocklist_refresh_hours: { min: 1, max: 720, unit: 'hours' },
  cache_size: { min: 0, max: 1_000_000, unit: 'entries' },
  upstream_timeout_ms: { min: 200, max: 10_000, unit: 'milliseconds' },
  forwarder_negative_ttl: { min: 0, max: MAX_TTL, unit: 'seconds' },
  default_ttl: { min: 1, max: MAX_TTL, unit: 'seconds' },
} satisfies Record<string, { min: number; max: number; shown?: number; unit: string }>;
type NumKey = keyof typeof NUMBERS;
const numberError = (v: string, r: { min: number; max: number; shown?: number; unit: string }) => wholeNumber(v, r) && wholeNumber(v, { ...r, max: r.shown ?? r.max });
const NUM_KEYS = Object.keys(NUMBERS) as NumKey[];
type FieldKey = NumKey | 'allowed_networks' | 'block_mode';
const CARDS = {
  access: ['allowed_networks', 'rate_limit_qps', 'rate_limit_burst'],
  blocking: ['block_mode', 'blocked_ttl', 'blocklist_refresh_hours'],
  resolver: ['cache_size', 'upstream_timeout_ms', 'forwarder_negative_ttl', 'default_ttl'],
} satisfies Record<string, FieldKey[]>;
type CardKey = keyof typeof CARDS;
const CARD_KEYS = Object.keys(CARDS) as CardKey[];
type Draft = Record<FieldKey, string>;
const isNum = (k: FieldKey): k is NumKey => k in NUMBERS;
const fieldText = (d: Settings, k: FieldKey) => (k === 'allowed_networks' ? d.allowed_networks.join('\n') : String(d[k]));
const fieldValue = (k: FieldKey, raw: string) =>
  isNum(k)
    ? Number(raw.trim())
    : k === 'allowed_networks'
      ? raw
          .split('\n')
          .map((x) => x.trim())
          .filter(Boolean)
      : raw;
const cardDraft = (d: Settings, card: CardKey) => Object.fromEntries(CARDS[card].map((k) => [k, fieldText(d, k)])) as Partial<Draft>;
const fullDraft = (d: Settings) => Object.assign({}, ...CARD_KEYS.map((c) => cardDraft(d, c))) as Draft;
const fieldError = (k: FieldKey, raw: string) => (isNum(k) ? numberError(raw, NUMBERS[k]) : undefined);
const cardInvalid = (card: CardKey, d: Draft) => CARDS[card].some((k) => fieldError(k, d[k]));
const cardDirty = (card: CardKey, d: Draft, server: Settings) => cardInvalid(card, d) || CARDS[card].some((k) => JSON.stringify(fieldValue(k, d[k])) !== JSON.stringify(server[k]));

const BLOCK_MODES = [
  { value: 'null', label: '0.0.0.0 / :: (null IP)' },
  { value: 'nxdomain', label: 'NXDOMAIN (name does not exist)' },
];

export default function SettingsPage() {
  const { data, error, reload } = useLoad(() => api.get<Settings>('/api/settings'));
  const { data: tele, reload: reloadTele } = useLoad(() => api.get<TelemetryInfo>('/api/telemetry'));
  const [draft, setDraft] = useState<Draft | null>(null);
  const [base, setBase] = useState<Settings | undefined>();
  const [busy, setBusy] = useState<CardKey | null>(null);
  const [saved, setSaved] = useState<CardKey | null>(null);
  const [resetting, setResetting] = useState<CardKey | null>(null);
  const [flip, setFlip] = useState<Partial<Settings>>({});
  const uid = useId();
  const [privacy, setPrivacy] = useState(false);
  const admin = useCan('cluster_admin');
  const toast = useToast();
  if (data !== base) {
    setBase(data);
    if (data) {
      if (!draft || !base) setDraft(fullDraft(data));
      else setDraft(Object.assign({ ...draft }, ...CARD_KEYS.filter((c) => c === resetting || !cardDirty(c, draft, base)).map((c) => cardDraft(data, c))));
      setResetting(null);
    }
  }
  if (!data || !draft) return <LoadState error={error} retry={reload} what='the settings' />;
  const setField = (k: FieldKey, v: string) => {
    setDraft({ ...draft, [k]: v });
    setSaved(null);
  };
  const errors = Object.fromEntries(NUM_KEYS.map((k) => [k, numberError(draft[k], NUMBERS[k])])) as Record<NumKey, string | undefined>;
  const num = (key: NumKey, name: string, unit: string) => {
    const err = errors[key];
    const errId = `${uid}-${key}-error`;
    return (
      <div className='flex flex-col gap-1.5'>
        <div className='flex items-center gap-2.5'>
          <input
            className='input w-35 shrink-0'
            type='number'
            inputMode='numeric'
            min={NUMBERS[key].min}
            max={NUMBERS[key].max === Number.MAX_SAFE_INTEGER ? undefined : NUMBERS[key].max}
            required
            disabled={!admin}
            aria-label={name}
            aria-invalid={err ? true : undefined}
            aria-describedby={err ? errId : undefined}
            value={draft[key]}
            onChange={(e) => setField(key, e.target.value)}
          />
          <span className='whitespace-nowrap text-kumo-subtle'>{unit}</span>
        </div>
        {err && (
          <span id={errId} className='text-sm text-kumo-danger'>
            {err}
          </span>
        )}
      </div>
    );
  };
  const statusId = (card: CardKey) => `${uid}-${card}-status`;
  const focusStatus = (card: CardKey) => document.getElementById(statusId(card))?.focus();

  // Server wants the whole object
  const save = async (card: CardKey) => {
    if (cardInvalid(card, draft)) return;
    const payload: Settings = { ...data, ...Object.fromEntries(CARDS[card].map((k) => [k, fieldValue(k, draft[k])])) };
    setBusy(card);
    try {
      await api.put('/api/settings', payload);
      toast('Settings saved and applied to all nodes');
      setResetting(card);
      await reload();
      reloadTele();
      setSaved(card);
      focusStatus(card);
    } catch (e) {
      toast(errMsg(e), true);
    } finally {
      setBusy(null);
    }
  };
  const discard = (card: CardKey) => {
    setDraft({ ...draft, ...cardDraft(data, card) });
    setSaved(null);
    focusStatus(card);
  };
  const footer = (card: CardKey) =>
    admin && (
      <SaveFooter
        id={statusId(card)}
        dirty={cardDirty(card, draft, data)}
        invalid={cardInvalid(card, draft)}
        busy={busy === card}
        saved={saved === card}
        onSave={() => save(card)}
        onDiscard={() => discard(card)}
      />
    );
  const apply = async (p: Partial<Settings>) => {
    setFlip((f) => ({ ...f, ...p }));
    try {
      await api.put('/api/settings', { ...data, ...p });
      toast('Settings saved and applied to all nodes');
      await reload();
      reloadTele();
    } catch (e) {
      toast(errMsg(e), true);
    } finally {
      setFlip((f) => Object.fromEntries(Object.entries(f).filter(([k]) => !(k in p))));
    }
  };
  const s = { ...data, ...flip };
  const teleOn = s.telemetry && !tele?.env_off;

  return (
    <Page title='Settings' sub='Cluster-wide settings. They are replicated to every node.' docs='configuration'>
      <ReadOnlyNotice />
      <Card title='Access' flush footer={footer('access')}>
        <Row label='Allowed networks' help='Only clients in these networks get answers; everything else is refused. Keeps the server from becoming an open resolver.'>
          {(labelId, helpId) => (
            <textarea
              className='input'
              rows={6}
              disabled={!admin}
              aria-labelledby={labelId}
              aria-describedby={helpId}
              value={draft.allowed_networks}
              onChange={(e) => setField('allowed_networks', e.target.value)}
            />
          )}
        </Row>
        <Row label='Rate limit' help='Queries per second per client, with a burst allowance. 0 turns it off. Loopback is never limited.'>
          <div className='flex flex-wrap items-start gap-x-6 gap-y-3'>
            {num('rate_limit_qps', 'Rate limit in queries per second', 'per second')}
            {num('rate_limit_burst', 'Rate limit burst in queries', 'burst')}
          </div>
        </Row>
      </Card>

      <Card
        title='Ad and tracker blocking'
        docs='guides/filtering'
        flush
        footer={footer('blocking')}
        sub='Global switch. Client rules can turn blocking off for single networks.'
        actions={<Toggle size='base' checked={s.blocking_enabled} disabled={!admin} onChange={(v) => apply({ blocking_enabled: v })} ariaLabel='Ad and tracker blocking' />}
      >
        <div className='border-t border-kumo-fill'>
          <Row label='Blocked answer' help='Null answers make clients fail fast without retrying other servers.'>
            {(labelId, helpId) => (
              <Select
                className='w-full max-w-65'
                disabled={!admin}
                aria-labelledby={labelId}
                render={(props) => <button {...props} aria-describedby={helpId} />}
                value={draft.block_mode}
                onValueChange={(v: string | null) => v && setField('block_mode', v)}
                items={BLOCK_MODES}
              />
            )}
          </Row>
          <Row label='Blocked answer TTL' help='How long clients cache a blocked answer.'>
            {num('blocked_ttl', 'Blocked answer TTL in seconds', 'seconds')}
          </Row>
          <Row label='List refresh' help='How often every node downloads the subscribed blocklists again.'>
            {num('blocklist_refresh_hours', 'List refresh interval in hours', 'hours')}
          </Row>
        </div>
      </Card>

      <Card title='Resolver' docs='guides/upstreams-and-forwarding' flush footer={footer('resolver')}>
        <Row label='Cache size' help='Maximum cached responses per node.'>
          {num('cache_size', 'Cache size in entries', 'entries')}
        </Row>
        <Row label='Upstream timeout' help='Time to wait for one upstream before trying the next.'>
          {num('upstream_timeout_ms', 'Upstream timeout in milliseconds', 'ms')}
        </Row>
        <Row label='Forwarder negative TTL' help="Caps how long a 'name does not exist' answer from a conditional forwarder is cached, so newly joined machines resolve quickly.">
          {num('forwarder_negative_ttl', 'Forwarder negative TTL in seconds', 'seconds')}
        </Row>
        <Row label='Default record TTL' help='Used for records whose TTL is Auto.'>
          {num('default_ttl', 'Default record TTL in seconds', 'seconds')}
        </Row>
      </Card>

      <Card
        title='DNSSEC'
        sub='Request DNSSEC from upstreams and pass on their validation result (AD flag). Use validating upstreams such as Cloudflare or Quad9.'
        actions={<Toggle size='base' checked={s.dnssec} disabled={!admin} onChange={(v) => apply({ dnssec: v })} ariaLabel='DNSSEC' />}
      />

      <Card
        title='Send anonymous usage statistics'
        docs='telemetry'
        actions={<Toggle size='base' checked={teleOn} disabled={!admin || tele?.env_off} onChange={(v) => apply({ telemetry: v })} ariaLabel='Send anonymous usage statistics' />}
        sub={
          <>
            When it starts and then once a day, the controller sends one event per server to the WarrenDNS statistics server ({tele?.host ?? 'opapi.cavefire.net'}): role, WarrenDNS version, OS and version,
            kernel, the number of servers and anonymous ids of the cluster and the server. When it stops, it sends how long it ran. No names, IP addresses, configuration or queries. Nodes send nothing
            themselves.{' '}
            <a href={`${DOCS_URL}/telemetry`} target='_blank' rel='noreferrer'>
              Details
            </a>
            {' · '}
            <a
              href='#privacy'
              onClick={(e) => {
                e.preventDefault();
                setPrivacy(true);
              }}
            >
              Privacy policy
            </a>
          </>
        }
      >
        {(tele?.env_off || (tele?.enabled && (tele.status.last_sent || tele.status.last_error))) && (
          <div className='flex flex-col gap-1.5 text-sm'>
            {tele?.env_off && <div className='text-kumo-subtle'>Turned off on the controller with WARREN_TELEMETRY=off.</div>}
            {tele?.enabled && tele.status.last_sent && <div className='text-kumo-subtle'>Last sent {timeAgo(tele.status.last_sent)}.</div>}
            {tele?.enabled && tele.status.last_error && <div className='text-kumo-warning'>The last attempt failed: {tele.status.last_error}. It is tried again in an hour.</div>}
          </div>
        )}
        {tele && <WhatIsSent events={tele.events} />}
      </Card>
      {privacy && (
        <Modal title='Privacy policy: usage statistics' wide onClose={() => setPrivacy(false)}>
          <PrivacyPolicy host={tele?.host ?? 'opapi.cavefire.net'} />
        </Modal>
      )}
    </Page>
  );
}
