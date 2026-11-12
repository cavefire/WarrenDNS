import { cloneElement, createContext, isValidElement, useCallback, useContext, useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { CircleCheck, CircleExclamationPoint, Eye, Info, LoaderCircle, Pencil, RotateCw, Settings2, X } from 'lucide-react';
import { can, PERMISSIONS, permissionLabel, ZONE_LEVELS, zoneLevel, type Caller, type Permission, type ZoneLevel } from '../api';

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

type Toast = { id: number; text: string; error?: boolean };
const ToastContext = createContext<(text: string, error?: boolean) => void>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((text: string, error = false) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text, error }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), error ? 7000 : 3500);
  }, []);
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div className='fixed right-5 bottom-5 z-60 flex flex-col gap-2' role='status' aria-live='polite'>
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`flex max-w-105 items-center gap-2 rounded-md px-3.5 py-2.5 text-[13.5px] text-white shadow-[0_6px_20px_rgba(0,0,0,.2)] [&>svg]:size-4 [&>svg]:flex-none ${t.error ? 'bg-danger' : 'bg-fg'}`}
          >
            {t.error ? <CircleExclamationPoint /> : <CircleCheck />}
            {t.text}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  return useContext(ToastContext);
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

// also used by tables that renders their own <label>
export const toggleClass = 'relative inline-flex cursor-pointer items-center gap-2 select-none';
export const toggleInputClass = 'peer sr-only';
export const toggleTrackClass =
  "relative h-5 w-9 flex-none rounded-full bg-[#8b8d90] transition-colors after:absolute after:top-0.5 after:left-0.5 after:size-4 after:rounded-full after:bg-white after:shadow-[0_1px_2px_rgba(0,0,0,.2)] after:transition-transform after:content-[''] peer-checked:bg-primary peer-checked:after:translate-x-4 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-primary peer-disabled:opacity-50";

export function tabClass(active: boolean) {
  return `-mb-px border-b-2 px-3.5 py-2.5 font-medium whitespace-nowrap hover:no-underline ${active ? 'border-primary text-primary' : 'border-transparent text-muted hover:text-fg'}`;
}

export function Toggle({ checked, onChange, label, ariaLabel, disabled }: { checked: boolean; onChange: (v: boolean) => void; label?: ReactNode; ariaLabel?: string; disabled?: boolean }) {
  return (
    <label className={toggleClass}>
      <input type='checkbox' className={toggleInputClass} checked={checked} disabled={disabled} aria-label={ariaLabel} onChange={(e) => onChange(e.target.checked)} />
      <span className={toggleTrackClass} />
      {label && <span>{label}</span>}
    </label>
  );
}

// a list of checkboxes in a bordered box, labelled like a Field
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
    <fieldset className='flex min-w-0 flex-col gap-1.25'>
      <legend className='mb-1.25 text-small font-semibold text-muted'>{label}</legend>
      {options.length === 0 ? (
        <p className='rounded-md border border-dashed border-line px-3 py-2.5 text-small text-faint'>{empty}</p>
      ) : (
        <div className='max-h-66 overflow-y-auto rounded-md border border-line'>
          {options.map((o) => {
            const by = implied.includes(o.id);
            const off = disabled || by;
            return (
              <label key={o.id} className={`flex items-start gap-2.5 border-b border-line-soft px-3 py-2 last:border-b-0 ${off ? 'cursor-not-allowed' : 'cursor-pointer hover:bg-[#fafbfc]'}`}>
                <input
                  type='checkbox'
                  className='mt-0.5 size-3.5 flex-none'
                  checked={by || value.includes(o.id)}
                  disabled={off}
                  onChange={(e) => onChange(e.target.checked ? [...value, o.id] : value.filter((x) => x !== o.id))}
                />
                <span className={`min-w-0 ${off ? 'opacity-70' : ''}`}>
                  <span className='block leading-tight font-medium'>{o.label}</span>
                  {o.hint && <span className='mt-0.5 block text-small leading-[1.4] text-muted'>{o.hint}</span>}
                </span>
              </label>
            );
          })}
        </div>
      )}
      {hint && <span className='text-xs text-faint'>{hint}</span>}
    </fieldset>
  );
}

const LEVEL_ICONS: Record<ZoneLevel, ReactNode> = { view: <Eye />, edit: <Pencil />, manage: <Settings2 /> };

// permission badges: blue for the ones that change things
export function PermissionBadges({ permissions }: { permissions: Permission[] }) {
  if (!permissions.length) return <span className='text-faint'>-</span>;
  return (
    <span className='flex flex-wrap gap-1'>
      {PERMISSIONS.filter((p) => permissions.includes(p.id)).map((p) => (
        <span key={p.id} className={`badge ${p.id === 'cluster_viewer' ? '' : 'info'}`} title={p.hint}>
          {p.label}
        </span>
      ))}
    </span>
  );
}

// what the caller may do with a zone, the tooltip explains it
export function ZoneLevelBadge({ level }: { level: ZoneLevel }) {
  const l = ZONE_LEVELS.find((x) => x.id === level);
  return (
    <span className='badge' title={l?.hint}>
      {LEVEL_ICONS[level]}
      {l?.label ?? level} access
    </span>
  );
}

const FORM_CONTROLS = ['input', 'select', 'textarea'];

export function Field({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactNode }) {
  const auto = useId();
  let id: string | undefined;
  let control = children;
  if (isValidElement(children) && typeof children.type === 'string' && FORM_CONTROLS.includes(children.type)) {
    const el = children as ReactElement<{ 'id'?: string; 'aria-describedby'?: string }>;
    id = el.props.id ?? auto;
    control = cloneElement(el, { id, 'aria-describedby': hint ? `${id}-hint` : el.props['aria-describedby'] });
  }
  return (
    <div className='flex min-w-0 flex-col gap-1.25 [&>label]:text-small [&>label]:font-semibold [&>label]:text-muted'>
      <label htmlFor={id}>{label}</label>
      {control}
      {hint && (
        <span className='text-xs text-faint' id={id && `${id}-hint`}>
          {hint}
        </span>
      )}
    </div>
  );
}

export function Card({ title, sub, actions, id, children }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode; id?: string; children?: ReactNode }) {
  return (
    <section className='scroll-mt-18 rounded-lg border border-line bg-surface shadow-card' id={id}>
      <div className={`flex flex-wrap items-center justify-between gap-3 px-5 py-4 ${children ? 'border-b border-line-soft' : ''}`}>
        <div className='min-w-[min(100%,280px)] flex-1'>
          <h2>{title}</h2>
          {sub && <div className='mt-1 text-[13px] leading-[1.45] text-muted'>{sub}</div>}
        </div>
        {actions && <div className='flex flex-wrap items-center gap-2'>{actions}</div>}
      </div>
      {children}
    </section>
  );
}

export function Loading() {
  return (
    <div className='p-10 text-center text-faint'>
      <LoaderCircle className='animate-spin' size={20} />
    </div>
  );
}

export function LoadState({ error, retry, what }: { error?: string; retry: () => void; what: string }) {
  if (!error) return <Loading />;
  return (
    <div className='flex flex-col items-center gap-2.5 px-5 py-10 text-center text-muted' role='alert'>
      <CircleExclamationPoint className='size-7 text-danger' />
      <h3 className='text-fg'>Could not load {what}</h3>
      <p className='max-w-130 text-small'>{error}</p>
      <button className='btn' onClick={retry}>
        <RotateCw /> Try again
      </button>
    </div>
  );
}

// label around a hidden input isn't keyboard reachable, so a real button
export function FileButton({ accept, onFile, className = 'btn', children }: { accept: string; onFile: (f: File) => void; className?: string; children: ReactNode }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button type='button' className={className} onClick={() => input.current?.click()}>
        {children}
      </button>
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

export function FormError({ children }: { children: ReactNode }) {
  if (!children) return null;
  return (
    <div className='rounded-md border border-[#f3c9c6] bg-danger-soft px-3 py-2 text-[13px] text-danger' role='alert'>
      {children}
    </div>
  );
}

export function Empty({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className='flex flex-col items-center gap-2.5 px-5 py-12 text-center text-muted [&>svg]:size-8.5 [&>svg]:text-faint'>
      {icon}
      <h3 className='text-fg'>{title}</h3>
      {children}
    </div>
  );
}

export function Notice({ children, warn }: { children: ReactNode; warn?: boolean }) {
  return (
    <div
      className={`flex items-start gap-2.5 rounded-md border px-3.5 py-3 text-[13px] leading-[1.45] [&>svg]:mt-px [&>svg]:size-4 [&>svg]:flex-none ${warn ? 'border-[#f2dcac] bg-warn-soft text-[#5e3a00]' : 'border-[#c9dbf6] bg-primary-soft text-[#173b72]'}`}
    >
      {warn ? <CircleExclamationPoint /> : <Info />}
      <div>{children}</div>
    </div>
  );
}

export function Modal({ title, children, footer, onClose, wide }: { title: ReactNode; children: ReactNode; footer?: ReactNode; onClose: () => void; wide?: boolean }) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose]);
  return (
    <div className='fixed inset-0 z-50 grid place-items-center bg-[rgba(20,22,26,0.45)] p-5' onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`flex max-h-[90vh] flex-col rounded-[10px] bg-surface shadow-[0_12px_40px_rgba(0,0,0,.25)] ${wide ? 'w-[min(820px,100%)]' : 'w-[min(560px,100%)]'}`} role='dialog' aria-modal='true'>
        <div className='flex items-center justify-between px-5.5 pt-4.5'>
          <h2>{title}</h2>
          <button className='btn btn-ghost btn-icon' onClick={onClose} aria-label='Close'>
            <X />
          </button>
        </div>
        <div className='flex flex-col gap-3.5 overflow-y-auto px-5.5 py-4'>{children}</div>
        {footer && <div className='flex justify-end gap-2 border-t border-line-soft px-5.5 py-3.5'>{footer}</div>}
      </div>
    </div>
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
      title={title}
      onClose={onClose}
      footer={
        <>
          <button className='btn' onClick={onClose}>
            Cancel
          </button>
          <button
            className={`btn ${safe ? 'btn-primary' : 'btn-danger-solid'}`}
            disabled={busy}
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
          </button>
        </>
      }
    >
      <div className='text-muted'>{children}</div>
    </Modal>
  );
}

export function PageHead({ title, sub, actions }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className='flex flex-wrap items-end justify-between gap-4'>
      <div>
        <h1>{title}</h1>
        {sub && <p className='mt-1.5 max-w-190 leading-[1.45] text-muted'>{sub}</p>}
      </div>
      {actions && <div className='flex flex-wrap items-center gap-2.5'>{actions}</div>}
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
  return e instanceof Error ? e.message : String(e);
}
