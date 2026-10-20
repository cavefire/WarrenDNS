import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

const OPEN_DELAY = 200;
const WARM_FOR = 400;
const GAP = 6;
const MARGIN = 8;

type Tip = { el: HTMLElement; text: string };

let seq = 0;

function takeTitle(el: HTMLElement): string {
  const t = el.getAttribute('title');
  if (t !== null) {
    el.removeAttribute('title');
    if (t) {
      el.dataset.tip = t;
      if (!el.hasAttribute('aria-label') && !el.textContent?.trim()) el.setAttribute('aria-label', t);
    } else delete el.dataset.tip;
  }
  return el.dataset.tip ?? '';
}

function tipTarget(node: EventTarget | null): HTMLElement | null {
  if (!(node instanceof Element)) return null;
  const el = node.closest<HTMLElement>('[title], [data-tip]');
  return el && takeTitle(el) ? el : null;
}

export function TooltipLayer() {
  const [tip, setTip] = useState<Tip | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number; below: boolean } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const id = useRef(`tip-${++seq}`);

  useEffect(() => {
    let timer: number | undefined;
    let shown: HTMLElement | null = null;
    let closedAt = 0;
    let watch: MutationObserver | null = null;

    const hide = () => {
      clearTimeout(timer);
      watch?.disconnect();
      watch = null;
      if (shown) {
        shown.removeAttribute('aria-describedby');
        closedAt = Date.now();
      }
      shown = null;
      setTip(null);
    };
    const show = (el: HTMLElement, now = false) => {
      clearTimeout(timer);
      const open = () => {
        if (!el.isConnected) return;
        watch?.disconnect();
        shown = el;
        el.setAttribute('aria-describedby', id.current);
        setTip({ el, text: el.dataset.tip ?? '' });
        watch = new MutationObserver(() => {
          const text = takeTitle(el);
          if (!text) hide();
          else setTip({ el, text });
        });
        watch.observe(el, { attributes: true, attributeFilter: ['title'] });
      };
      if (now || Date.now() - closedAt < WARM_FOR) open();
      else timer = window.setTimeout(open, OPEN_DELAY);
    };

    const over = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      const el = tipTarget(e.target);
      if (el === shown) return;
      if (!el) {
        if (shown) hide();
        else clearTimeout(timer);
        return;
      }
      if (shown) {
        hide();
        show(el, true);
      } else show(el);
    };
    const out = (e: PointerEvent) => {
      if (!e.relatedTarget) hide();
    };
    const focusIn = (e: FocusEvent) => {
      const el = tipTarget(e.target);
      if (el && (e.target as Element).matches(':focus-visible')) show(el);
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && hide();

    document.addEventListener('pointerover', over);
    document.addEventListener('pointerout', out);
    document.addEventListener('pointerdown', hide, true);
    document.addEventListener('focusin', focusIn);
    document.addEventListener('focusout', hide);
    document.addEventListener('keydown', key);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('blur', hide);
    return () => {
      hide();
      document.removeEventListener('pointerover', over);
      document.removeEventListener('pointerout', out);
      document.removeEventListener('pointerdown', hide, true);
      document.removeEventListener('focusin', focusIn);
      document.removeEventListener('focusout', hide);
      document.removeEventListener('keydown', key);
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('blur', hide);
    };
  }, []);

  useLayoutEffect(() => {
    if (!tip || !box.current) return setPos(null);
    const r = tip.el.getBoundingClientRect();
    const b = box.current.getBoundingClientRect();
    const below = r.top - GAP - b.height < MARGIN;
    const left = Math.min(Math.max(r.left + r.width / 2 - b.width / 2, MARGIN), window.innerWidth - b.width - MARGIN);
    setPos({ top: below ? r.bottom + GAP : r.top - GAP - b.height, left, below });
  }, [tip]);

  if (!tip) return null;
  return createPortal(
    <div
      ref={box}
      id={id.current}
      role='tooltip'
      className={`pointer-events-none fixed z-100 max-w-[320px] rounded-md bg-fg px-2.5 py-1.5 text-xs leading-[1.4] font-medium wrap-break-word whitespace-pre-line text-white shadow-[0_4px_14px_rgba(0,0,0,.2)] ${pos ? 'tip-in' : 'invisible'}`}
      style={pos ? { top: pos.top, left: pos.left, ['--tip-from' as string]: pos.below ? '-3px' : '3px' } : { top: 0, left: 0 }}
    >
      {tip.text}
    </div>,
    document.body
  );
}
