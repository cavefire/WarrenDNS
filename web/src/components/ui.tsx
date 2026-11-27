import { Component, cloneElement, createContext, isValidElement, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ErrorInfo, type ReactElement, type ReactNode } from 'react';
import { Badge, Banner, Button, Checkbox, Dialog, Empty as KumoEmpty, InputGroup, LayerCard, LinkButton, Loader, Select, Switch, useKumoToastManager } from '@cloudflare/kumo';
import {
  ArrowClockwiseIcon,
  BookOpenIcon,
  CaretLeftIcon,
  CaretRightIcon,
  EyeIcon,
  GearSixIcon,
  InfoIcon,
  MagnifyingGlassIcon,
  PencilSimpleIcon,
  WarningCircleIcon,
  WarningIcon,
  XIcon,
} from '@phosphor-icons/react';
import { can, DOCS_URL, PERMISSIONS, permissionLabel, ZONE_LEVELS, zoneLevel, type Caller, type Permission, type ZoneLevel } from '../api';

export const SessionContext = createContext<{ me: Caller; logout: () => void } | null>(null);

export function useSession() {
  const s = useContext(SessionContext);
  if (!s) throw new Error('no session');
  return s;
}

export function useCan(p: Permission) {
  return can(useSession().me, p);
}

export function useZoneLevel(id: string | undefined) {
  const { me } = useSession();
  return id ? zoneLevel(me, id) : null;
}

export function useToast() {
  const toasts = useKumoToastManager();
  return useCallback((text: string, error = false) => toasts.add({ title: text, variant: error ? 'error' : 'success', timeout: error ? 7000 : 3500 }), [toasts]);
}

export function useLoad<T>(fn: () => Promise<T>, deps: unknown[] = [], intervalMs?: number) {
  const [data, setData] = useState<T | undefined>();
  const [error, setError] = useState<string | undefined>();
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const reload = useCallback(async () => {
    try {
      setData(await fnRef.current());
      setError(undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);
  useEffect(() => {
    reload();
    if (!intervalMs) return;
    const t = setInterval(reload, intervalMs);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { data, error, reload, setData };
}

export function Toggle({
  checked,
  onChange,
  label,
  ariaLabel,
  disabled,
  size = 'sm',
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label?: ReactNode;
  ariaLabel?: string;
  disabled?: boolean;
  size?: 'sm' | 'base';
}) {
  // onClick on Switch replaces Base UI's own handler and it never flips, wrapper only stops the click reaching the row
  // no label -> block, an inline switch sits on the baseline 2px above the row middle
  return (
    <span className={label ? 'flex w-fit max-w-full' : 'flex w-fit'} onClick={(e) => e.stopPropagation()}>
      <Switch size={size} checked={checked} disabled={disabled} label={label} aria-label={ariaLabel} onCheckedChange={onChange} />
    </span>
  );
}

export function CheckList({
  label,
  hint,
  options,
  value,
  onChange,
  disabled,
  implied = [],
  empty,
}: {
  label: ReactNode;
  hint?: ReactNode;
  options: { id: string; label: ReactNode; hint?: ReactNode }[];
  value: string[];
  onChange: (v: string[]) => void;
  disabled?: boolean;
  implied?: string[];
  empty?: ReactNode;
}) {
  return (
    <fieldset className='flex min-w-0 flex-col gap-2'>
      <legend className='mb-2 text-base font-medium'>{label}</legend>
      {options.length === 0 ? (
        <p className='rounded-lg border border-dashed border-kumo-line px-3 py-2.5 text-kumo-subtle'>{empty}</p>
      ) : (
        <div className='max-h-66 overflow-y-auto rounded-lg bg-kumo-base ring ring-kumo-line'>
          {options.map((o) => {
            const by = implied.includes(o.id);
            const off = disabled || by;
            return (
              <div key={o.id} className={`flex items-start gap-2.5 border-b border-kumo-fill px-3 py-2.5 last:border-b-0 ${off ? '' : 'hover:bg-kumo-overlay'}`}>
                <Checkbox
                  className='mt-0.5'
                  checked={by || value.includes(o.id)}
                  disabled={off}
                  label={
                    <span className={`min-w-0 ${off ? 'opacity-70' : ''}`}>
                      <span className='block leading-5 font-medium'>{o.label}</span>
                      {o.hint && <span className='mt-0.5 block text-sm font-normal text-kumo-subtle'>{o.hint}</span>}
                    </span>
                  }
                  onCheckedChange={(c) => onChange(c ? [...value, o.id] : value.filter((x) => x !== o.id))}
                />
              </div>
            );
          })}
        </div>
      )}
      {hint && <span className='text-sm text-kumo-subtle'>{hint}</span>}
    </fieldset>
  );
}

const LEVEL_ICONS: Record<ZoneLevel, ReactNode> = { view: <EyeIcon />, edit: <PencilSimpleIcon />, manage: <GearSixIcon /> };

export function PermissionBadges({ permissions }: { permissions: Permission[] }) {
  if (!permissions.length) return <Dash />;
  return (
    <span className='flex flex-wrap gap-1'>
      {PERMISSIONS.filter((p) => permissions.includes(p.id)).map((p) => (
        <span key={p.id} title={p.hint}>
          <Badge variant={p.id === 'cluster_viewer' ? 'secondary' : 'info'}>{p.label}</Badge>
        </span>
      ))}
    </span>
  );
}

export function ZoneLevelBadge({ level }: { level: ZoneLevel }) {
  const l = ZONE_LEVELS.find((x) => x.id === level);
  return (
    <span title={l?.hint}>
      <Badge variant='outline' icon={LEVEL_ICONS[level]}>
        {l?.label ?? level} access
      </Badge>
    </span>
  );
}

export function TypeBadge({ type }: { type: string }) {
  return (
    <Badge variant='secondary' className='min-w-12 justify-center font-mono'>
      {type}
    </Badge>
  );
}

export function SearchInput({ value, onChange, placeholder, className = '' }: { value: string; onChange: (v: string) => void; placeholder: string; className?: string }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <InputGroup className={className}>
      <InputGroup.Addon>
        <MagnifyingGlassIcon className='text-kumo-subtle' />
      </InputGroup.Addon>
      <InputGroup.Input ref={input} type='search' placeholder={placeholder} aria-label={placeholder} value={value} onChange={(e: React.ChangeEvent<HTMLInputElement>) => onChange(e.target.value)} />
      {value && (
        <InputGroup.Addon align='end'>
          <InputGroup.Button
            variant='ghost'
            shape='square'
            icon={<XIcon />}
            aria-label='Clear the search'
            onClick={() => {
              onChange('');
              // button unmounts, keep focus in the field
              input.current?.focus();
            }}
          />
        </InputGroup.Addon>
      )}
    </InputGroup>
  );
}

export function Dash() {
  return <span className='text-kumo-subtle'>—</span>;
}

const FORM_CONTROLS = ['input', 'select', 'textarea'];

export function Field({ label, hint, optional, error, children }: { label: ReactNode; hint?: ReactNode; optional?: boolean; error?: ReactNode; children: ReactNode }) {
  const auto = useId();
  let id: string | undefined;
  let control = children;
  if (isValidElement(children) && typeof children.type === 'string' && FORM_CONTROLS.includes(children.type)) {
    const el = children as ReactElement<{ 'id'?: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean | 'true' | 'false'; 'className'?: string }>;
    id = el.props.id ?? auto;
    const describedBy = [el.props['aria-describedby'], hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ') || undefined;
    control = cloneElement(el, {
      id,
      'aria-describedby': describedBy,
      ...(error ? { 'aria-invalid': true, 'className': `${el.props.className ?? ''} invalid`.trim() } : {}),
    });
  }
  return (
    <div className='flex min-w-0 flex-col gap-2'>
      <label htmlFor={id} className='text-base font-medium'>
        {label}
        {optional && <span className='font-normal text-kumo-subtle'> (optional)</span>}
      </label>
      {control}
      {error && (
        <span className='text-sm text-kumo-danger' id={id && `${id}-error`}>
          {error}
        </span>
      )}
      {hint && (
        <span className='text-sm text-kumo-subtle' id={id && `${id}-hint`}>
          {hint}
        </span>
      )}
    </div>
  );
}

export function DocsLink({ path, label = 'Documentation', compact }: { path: string; label?: string; compact?: boolean }) {
  const href = path.startsWith('http') ? path : `${DOCS_URL}/${path.replace(/^\//, '')}`;
  if (compact)
    return (
      <a
        href={href}
        target='_blank'
        rel='noreferrer'
        title={label}
        aria-label={label}
        className='inline-grid size-7 place-items-center rounded-full text-kumo-subtle ring ring-kumo-line hover:bg-kumo-tint hover:text-kumo-default'
      >
        <BookOpenIcon size={14} />
      </a>
    );
  return (
    <LinkButton href={href} external variant='secondary' icon={<BookOpenIcon />}>
      {label}
    </LinkButton>
  );
}

export function Card({
  title,
  sub,
  actions,
  id,
  docs,
  flush,
  footer,
  children,
}: {
  title: ReactNode;
  sub?: ReactNode;
  actions?: ReactNode;
  id?: string;
  docs?: string;
  flush?: boolean;
  footer?: ReactNode;
  children?: ReactNode;
}) {
  const body = sub || children || footer;
  const controls = docs || actions;
  return (
    <section id={id} className='min-w-0 scroll-mt-[calc(var(--spacing-header)+16px)]'>
      <LayerCard>
        {/* LayerCard tucks 8px under each edge (-my-2), 64px shows as 48 */}
        <LayerCard.Secondary className='min-h-16 flex-wrap gap-x-3 gap-y-2 py-4'>
          <h2 className='min-w-0 flex-1 text-base leading-6 font-medium text-kumo-subtle'>{title}</h2>
          {controls && (
            <div className='flex flex-wrap items-center gap-2'>
              {docs && <DocsLink path={docs} compact />}
              {actions}
            </div>
          )}
        </LayerCard.Secondary>
        {body && (
          <LayerCard.Primary className='gap-0 p-0'>
            {sub && <div className={`text-block px-4 pt-4 leading-normal text-kumo-subtle ${children || footer ? '' : 'pb-4'}`}>{sub}</div>}
            {children && (flush ? <div className={sub ? 'mt-4' : ''}>{children}</div> : <div className='flex flex-col gap-4 p-4'>{children}</div>)}
            {footer && <div className={`flex flex-wrap items-center justify-end gap-2 border-t border-kumo-fill px-4 py-3 ${children ? '' : 'mt-4'}`}>{footer}</div>}
          </LayerCard.Primary>
        )}
      </LayerCard>
    </section>
  );
}

export function TableBox({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`overflow-clip rounded-lg bg-kumo-base shadow-xs ring ring-kumo-line ${className}`}>{children}</div>;
}

export function BoxStrip({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`flex min-h-12 flex-wrap items-center gap-x-3 gap-y-2 bg-kumo-elevated px-4 py-2 text-kumo-subtle ${className}`}>{children}</div>;
}

export function NoMatches({ children }: { children: ReactNode }) {
  return <div className='border-kumo-fill p-6 text-center text-kumo-subtle not-first:border-t'>{children}</div>;
}

export function Loading() {
  return (
    <div className='grid place-items-center p-10 text-kumo-subtle'>
      <Loader />
    </div>
  );
}

export function LoadState({ error, retry, what }: { error?: string; retry: () => void; what: string }) {
  if (!error) return <Loading />;
  return (
    <div role='alert'>
      <KumoEmpty
        className='border-0 bg-transparent'
        icon={<WarningCircleIcon size={40} className='text-kumo-danger' />}
        title={`Could not load ${what}`}
        description={error}
        contents={
          <Button icon={<ArrowClockwiseIcon />} onClick={retry}>
            Try again
          </Button>
        }
      />
    </div>
  );
}

// label around a hidden input isn't keyboard reachable
export function FileButton({ accept, onFile, icon, variant = 'secondary', children }: { accept: string; onFile: (f: File) => void; icon?: ReactNode; variant?: 'secondary' | 'primary'; children: ReactNode }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button type='button' variant={variant} icon={icon} onClick={() => input.current?.click()}>
        {children}
      </Button>
      <input
        ref={input}
        type='file'
        className='hidden'
        accept={accept}
        tabIndex={-1}
        aria-hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) onFile(f);
        }}
      />
    </>
  );
}

// Kumo Banner is 1.375em / leading-snug, fractional px. whole pixels instead
const BANNER_LINES = '[&>span:first-child]:h-5 [&_.leading-snug]:leading-4.5 [&_.leading-snug.font-medium]:leading-5';

export function FormError({ children, id }: { children: ReactNode; id?: string }) {
  if (!children) return null;
  return (
    <div role='alert' id={id}>
      <Banner className={BANNER_LINES} variant='error' icon={<WarningCircleIcon weight='fill' />} description={children} />
    </div>
  );
}

export function Empty({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className='px-4 py-6 [&_svg.empty-icon]:size-10 [&_svg.empty-icon]:text-kumo-inactive'>
      <KumoEmpty
        className='border-0 bg-transparent'
        icon={isValidElement<{ className?: string }>(icon) ? cloneElement(icon, { className: 'empty-icon' }) : icon}
        title={title}
        contents={children && <div className='flex max-w-130 flex-col items-center gap-3 text-center text-kumo-subtle'>{children}</div>}
      />
    </div>
  );
}

export function Notice({ children, warn, title, onClose }: { children: ReactNode; warn?: boolean; title?: string; onClose?: () => void }) {
  return (
    <Banner
      className={BANNER_LINES}
      variant={warn ? 'alert' : 'default'}
      icon={warn ? <WarningIcon weight='fill' /> : <InfoIcon weight='fill' />}
      title={title}
      description={children}
      action={onClose && <Button variant='ghost' size='sm' shape='square' icon={<XIcon />} aria-label='Dismiss' onClick={onClose} />}
    />
  );
}

const isLost = (el: Element | null) => !el || el === document.body || !el.isConnected;

// menu item is gone by the time its dialog closes, remember what to refocus
let lastOutside: HTMLElement | null = null;
document.addEventListener(
  'focusin',
  (e) => {
    if (e.target instanceof HTMLElement && !e.target.closest('[role=dialog], [role=alertdialog], [role=menu], [role=listbox]')) lastOutside = e.target;
  },
  true
);

export function focusOrigin(): HTMLElement | null {
  const a = document.activeElement;
  if (a instanceof HTMLElement && a !== document.body && !a.closest('[role=menu], [role=listbox]')) return a;
  return lastOutside;
}

export function restoreFocus(el: HTMLElement | null) {
  const tryFocus = () => {
    if (isLost(document.activeElement) && el?.isConnected) el.focus({ preventScroll: true });
  };
  setTimeout(tryFocus, 0);
  // Base UI may still be in its exit animation, retry after
  setTimeout(tryFocus, 250);
}

export function focusWhenLost(find: () => HTMLElement | null | undefined) {
  const start = performance.now();
  const t = setInterval(() => {
    if (isLost(document.activeElement)) find()?.focus();
    if (performance.now() - start > 1200) clearInterval(t);
  }, 50);
}

// old h1 sticks around until React renders the new route, and pages may swap theirs after loading.
// so wait for a new h1 (or <main>) and keep focus on it while it settles
export function focusPage() {
  const old = document.querySelector('main h1');
  const start = performance.now();
  let done = false;
  const focus = (el: HTMLElement | null) => {
    if (!el) return;
    if (!el.hasAttribute('tabindex')) el.tabIndex = -1;
    el.focus({ preventScroll: true });
  };
  const t = setInterval(() => {
    const waited = performance.now() - start;
    const h1 = document.querySelector<HTMLElement>('main h1');
    const main = document.querySelector<HTMLElement>('main');
    if (!done) {
      if (h1 && (h1 !== old || waited > 500)) done = true;
      else if (waited > 1500) done = true;
      if (done) focus(h1 ?? main);
    } else if (isLost(document.activeElement)) focus(h1 ?? main);
    if (waited > 3000) clearInterval(t);
  }, 50);
}

export function useReturnFocus() {
  useLayoutEffect(() => {
    const origin = focusOrigin();
    return () => restoreFocus(origin);
  }, []);
}

export function fromStart(el: HTMLInputElement | null) {
  if (!el) return;
  const start = () => {
    try {
      if (document.activeElement === el) el.setSelectionRange(0, 0);
    } catch {
      // email/number have no selection
    }
    el.scrollLeft = 0;
  };
  start();
  requestAnimationFrame(start);
}

// autofocused fields only show the end of a long value otherwise
function showFieldStarts(body: HTMLDivElement | null) {
  if (!body) return;
  let touched = false;
  const touch = () => (touched = true);
  body.addEventListener('keydown', touch, true);
  body.addEventListener('pointerdown', touch, true);
  const scroll = () => {
    if (!touched) for (const i of body.querySelectorAll('input')) i.scrollLeft = 0;
  };
  // again once Base UI is done opening, it may move focus
  const frame = requestAnimationFrame(scroll);
  const later = setTimeout(scroll, 250);
  return () => {
    cancelAnimationFrame(frame);
    clearTimeout(later);
    body.removeEventListener('keydown', touch, true);
    body.removeEventListener('pointerdown', touch, true);
  };
}

export function Modal({ title, children, footer, onClose, wide, alert }: { title: ReactNode; children: ReactNode; footer?: ReactNode; onClose: () => void; wide?: boolean; alert?: boolean }) {
  useReturnFocus();
  const onOpenChange = (open: boolean) => !open && onClose();
  const content = (
    <Dialog size={wide ? 'xl' : 'lg'} className='flex max-h-[85dvh] flex-col'>
      {/* × stays on the first line when the title wraps (26px button, 24px line) */}
      <div className='flex items-start justify-between gap-4 px-4.5 pt-4'>
        <Dialog.Title className='min-w-0 text-lg leading-6 font-medium wrap-break-word'>{title}</Dialog.Title>
        {!alert && <Button variant='ghost' shape='square' size='sm' className='-my-px' icon={<XIcon />} aria-label='Close' onClick={onClose} />}
      </div>
      <div ref={showFieldStarts} className='flex min-h-0 flex-col gap-4 overflow-y-auto px-4.5 py-4'>
        {children}
      </div>
      {footer && <div className='flex flex-wrap justify-end gap-2 border-t border-kumo-hairline p-4.5'>{footer}</div>}
    </Dialog>
  );
  return alert ? (
    <Dialog.Root role='alertdialog' open onOpenChange={onOpenChange}>
      {content}
    </Dialog.Root>
  ) : (
    <Dialog.Root open onOpenChange={onOpenChange}>
      {content}
    </Dialog.Root>
  );
}

export function Confirm({
  title,
  children,
  confirmLabel = 'Delete',
  onConfirm,
  onClose,
  safe,
}: {
  title: string;
  children: ReactNode;
  confirmLabel?: string;
  safe?: boolean;
  onConfirm: () => Promise<void> | void;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      alert
      title={title}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant={safe ? 'primary' : 'destructive'}
            loading={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onConfirm();
                onClose();
              } finally {
                setBusy(false);
              }
            }}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className='leading-normal text-kumo-subtle'>{children}</div>
    </Modal>
  );
}

export function PageHead({ title, sub, actions, meta, docs }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode; meta?: ReactNode; docs?: string }) {
  return (
    <header className='flex flex-wrap items-start justify-between gap-x-6 gap-y-4 pb-6 md:pb-8 lg:pb-9'>
      <div className='flex min-w-0 flex-1 basis-80 flex-col gap-2'>
        <h1 className='wrap-break-word outline-none' tabIndex={-1}>
          {title}
        </h1>
        {sub && <p className='max-w-190 leading-normal text-kumo-subtle'>{sub}</p>}
      </div>
      {(meta || docs || actions) && (
        <div className='flex max-w-full flex-wrap items-center gap-2'>
          {meta}
          {docs && <DocsLink path={docs} />}
          {actions}
        </div>
      )}
    </header>
  );
}

export function Page({ title, sub, actions, meta, docs, children }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode; meta?: ReactNode; docs?: string; children: ReactNode }) {
  return (
    <div className='flex min-w-0 flex-col'>
      <PageHead title={title} sub={sub} actions={actions} meta={meta} docs={docs} />
      <div className='grid min-w-0 gap-y-4 *:min-w-0 xl:gap-y-6'>{children}</div>
    </div>
  );
}

export function ListToolbar({
  search,
  filters,
  actions,
  primary,
  children,
}: {
  search?: { value: string; onChange: (v: string) => void; placeholder: string };
  filters?: ReactNode;
  actions?: ReactNode;
  primary?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className='flex min-w-0 flex-col gap-4'>
      <div className='flex flex-wrap items-center gap-2'>
        {search && <SearchInput className='min-w-0 flex-1 basis-60 max-sm:basis-full' placeholder={search.placeholder} value={search.value} onChange={search.onChange} />}
        {filters && <div className='flex flex-wrap items-center gap-2 max-sm:order-2 max-sm:w-full'>{filters}</div>}
        {(actions || primary) && (
          <div className='ml-auto flex flex-wrap items-center justify-end gap-2 max-sm:contents'>
            {actions && <div className='flex flex-wrap items-center gap-2 max-sm:order-2'>{actions}</div>}
            {primary && <div className='flex flex-wrap items-center gap-2 max-sm:order-1 max-sm:w-full max-sm:*:flex-1 max-sm:*:justify-center'>{primary}</div>}
          </div>
        )}
      </div>
      {children}
    </div>
  );
}

// server gets size + 1 rows, hasNext = it returned more
export function Pager({
  page,
  size,
  sizes = [25, 50, 100],
  hasNext,
  count,
  onPage,
  onSize,
}: {
  page: number;
  size: number;
  sizes?: number[];
  hasNext: boolean;
  count: number;
  onPage: (page: number) => void;
  onSize: (size: number) => void;
}) {
  const from = (page - 1) * size + 1;
  // the button you paged with goes disabled on first/last page, keep focus in the pager
  const box = useRef<HTMLDivElement>(null);
  const went = useRef<'prev' | 'next' | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el || !went.current) return;
    const active = document.activeElement;
    if (active && active !== document.body && !el.contains(active)) {
      went.current = null;
      return;
    }
    const status = el.querySelector<HTMLElement>('[data-pager=status]');
    if (active && active !== document.body && active !== status && !(active as HTMLButtonElement).disabled) return;
    const [prev, next] = [el.querySelector<HTMLButtonElement>('[data-pager=prev]'), el.querySelector<HTMLButtonElement>('[data-pager=next]')];
    const other = went.current === 'next' ? prev : next;
    if (other && !other.disabled) {
      other.focus();
      went.current = null;
    } else status?.focus();
  }, [page, hasNext, count]);
  return (
    <div ref={box} className='flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-kumo-fill px-4 py-2'>
      <span data-pager='status' tabIndex={-1} className='text-kumo-subtle tabular-nums outline-none' aria-live='polite'>
        {count > 0 ? `Showing ${from.toLocaleString('en-US')}–${(from + count - 1).toLocaleString('en-US')}` : 'Nothing on this page'}
      </span>
      <div className='flex flex-wrap items-center gap-2'>
        <Select
          aria-label='Rows per page'
          className='w-32'
          value={String(size)}
          onValueChange={(v: string | null) => v && onSize(Number(v))}
          items={sizes.map((n) => ({ value: String(n), label: `${n} per page` }))}
        />
        <Button
          data-pager='prev'
          icon={<CaretLeftIcon />}
          disabled={page <= 1}
          onClick={() => {
            went.current = page - 1 <= 1 ? 'prev' : null;
            onPage(page - 1);
          }}
        >
          Previous
        </Button>
        <Button
          data-pager='next'
          disabled={!hasNext}
          onClick={() => {
            went.current = 'next';
            onPage(page + 1);
          }}
        >
          Next
          <CaretRightIcon />
        </Button>
      </div>
    </div>
  );
}

export function ReadOnlyNotice({ need = 'cluster_admin', allowed }: { need?: Permission; allowed?: boolean }) {
  const has = useCan(need);
  if (allowed ?? has) return null;
  return <Notice>You have read-only access here. Changes need the {permissionLabel(need)} permission.</Notice>;
}

export function sentence(s: string) {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

export function errMsg(e: unknown) {
  return sentence(e instanceof Error ? e.message : String(e));
}

export class ErrorBoundary extends Component<{ children: ReactNode; resetKey?: string; inline?: boolean }, { error: Error | null; key?: string }> {
  state: { error: Error | null; key?: string } = { error: null, key: this.props.resetKey };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  static getDerivedStateFromProps(props: { resetKey?: string }, state: { error: Error | null; key?: string }) {
    return props.resetKey !== state.key ? { error: null, key: props.resetKey } : null;
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('render error', error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const box = (
      <div className='flex w-full max-w-130 flex-col items-center gap-4 rounded-lg bg-kumo-base px-6 py-8 text-center shadow-xs ring ring-kumo-line'>
        <WarningCircleIcon size={40} className='text-kumo-danger' aria-hidden />
        <div role='alert' className='flex flex-col gap-2'>
          <h1 tabIndex={-1} className='text-xl font-semibold outline-none'>
            Something went wrong
          </h1>
          <p className='leading-normal text-kumo-subtle'>This part of WarrenDNS ran into an error and could not be shown. Reloading the page usually helps; your saved settings are not affected.</p>
        </div>
        <Button variant='primary' icon={<ArrowClockwiseIcon />} onClick={() => location.reload()}>
          Reload the page
        </Button>
        <details className='w-full text-left text-sm text-kumo-subtle'>
          <summary className='cursor-pointer'>Technical details</summary>
          <p className='mt-2 font-mono wrap-anywhere'>{error.message}</p>
        </details>
      </div>
    );
    if (this.props.inline) return <div className='grid place-items-center py-10'>{box}</div>;
    return <main className='grid min-h-screen place-items-center bg-kumo-canvas px-4 py-10'>{box}</main>;
  }
}

export function wholeNumber(raw: string, { min, max, unit }: { min: number; max: number; unit?: string }): string | undefined {
  const t = raw.trim();
  const n = Number(t);
  if (t !== '' && /^-?\d+$/.test(t) && n >= min && n <= max) return undefined;
  const f = (x: number) => x.toLocaleString('en-US');
  return `Enter a whole number from ${f(min)} to ${f(max)}${unit ? ` ${unit}` : ''}.`;
}

const savedHandoff = new Map<string, number>();

// focus moves to the status after save/discard so the disabled button doesn't drop it
export function SaveFooter({
  id,
  dirty,
  invalid = false,
  busy,
  saved = false,
  onSave,
  onDiscard,
  label = 'Save changes',
  busyLabel,
}: {
  id?: string;
  dirty: boolean;
  invalid?: boolean;
  busy: boolean;
  saved?: boolean;
  onSave: () => void;
  onDiscard: () => void;
  label?: string;
  busyLabel?: string;
}) {
  const status = useRef<HTMLSpanElement>(null);
  const saveBox = {
    get current() {
      return status.current?.parentElement ?? null;
    },
  };
  const pending = useRef(false);
  const doneAt = useRef(0);
  const wasBusy = useRef(busy);
  const [note, setNote] = useState<'' | 'saved' | 'discarded'>('');
  useEffect(() => {
    // old card's cleanup runs after the new one rendered, take over here
    if (id && savedHandoff.get(id)! > Date.now() - 5000) {
      setNote('saved');
      status.current?.focus();
    }
    if (id) savedHandoff.delete(id);
    return () => {
      if (id && pending.current && doneAt.current > Date.now() - 5000) savedHandoff.set(id, Date.now());
    };
  }, [id]);
  useEffect(() => {
    const finished = wasBusy.current && !busy;
    wasBusy.current = busy;
    if (finished) doneAt.current = Date.now();
    if (!pending.current || busy) {
      if (dirty && !pending.current) setNote('');
      return;
    }
    if (dirty) {
      // Kumo disabled the button while busy, give focus back
      if (finished && (!document.activeElement || document.activeElement === document.body)) saveBox.current?.querySelector<HTMLElement>('[data-save]')?.focus();
      return;
    }
    pending.current = false;
    if (doneAt.current > Date.now() - 5000) {
      setNote('saved');
      status.current?.focus();
    }
  }, [dirty, busy]);
  return (
    <>
      <span ref={status} id={id} tabIndex={-1} role='status' className={`mr-auto outline-none ${dirty ? 'font-medium' : 'text-kumo-subtle'}`}>
        {dirty && invalid ? 'Correct the highlighted fields to save.' : dirty ? 'Unsaved changes.' : note === 'discarded' ? 'Changes discarded.' : saved || note === 'saved' ? 'Saved.' : ''}
      </span>
      <Button
        disabled={!dirty || busy}
        onClick={() => {
          pending.current = false;
          onDiscard();
          setNote('discarded');
          status.current?.focus();
        }}
      >
        Discard
      </Button>
      <Button
        data-save
        variant='primary'
        disabled={!dirty || invalid}
        loading={busy}
        onClick={() => {
          pending.current = true;
          onSave();
        }}
      >
        {busy && busyLabel ? busyLabel : label}
      </Button>
    </>
  );
}
