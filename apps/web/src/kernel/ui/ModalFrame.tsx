import { createContext, useContext, useId, useLayoutEffect, useRef, type ReactNode, type KeyboardEventHandler } from 'react';
import { X } from 'lucide-react';
import { useStore } from '../../lib/store.js';
import { isLazyLoading, subscribeLazyLoading } from './lazyLoading.js';

interface ModalEntry {
  dialog: HTMLDivElement;
  focus: () => void;
}

const modalStack: ModalEntry[] = [];
const modalListeners = new Set<() => void>();
let nextModalZ = 100;
let rootOpener: HTMLElement | null = null;

function notifyModalStack() {
  for (const listener of modalListeners) listener();
}

export function subscribeModalStack(listener: () => void): () => void {
  modalListeners.add(listener);
  return () => { modalListeners.delete(listener); };
}

export function getOpenModalCount(): number {
  return modalStack.length;
}

function focusPaneFallback(pane: HTMLElement) {
  pane.focus({ preventScroll: true });
  if (document.activeElement && document.activeElement !== document.body && pane.contains(document.activeElement)) return;
  const scope = pane.querySelector<HTMLElement>('.leaf-body') ?? pane;
  const candidates = [...scope.querySelectorAll<HTMLElement>(
    'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [tabindex="-1"]',
  )].filter(element => element.getClientRects().length && !element.closest('[inert]'));
  const target = candidates[0] ?? pane;
  target.focus({ preventScroll: true });
}

/** Restore a durable opener or focus the active workspace pane. */
export function restoreFocus(prev: HTMLElement | SVGElement | null) {
  const pane = document.querySelector<HTMLElement>('.active-leaf');
  if (prev && prev.isConnected && prev !== document.body && !ref0(prev) &&
      !prev.closest('[role="menu"]') && prev.getClientRects().length) {
    const editor = prev.closest<HTMLElement & { inkView?: { focus(): void } }>('.pm-script');
    if (!editor || pane?.contains(editor)) {
      if (editor?.inkView) editor.inkView.focus();
      else prev.focus({ preventScroll: true });
      if (document.activeElement === prev || prev.contains(document.activeElement)) return;
    }
  }
  const view = useStore.getState().activeView;
  if (view && !view.isDestroyed && pane?.contains(view.dom) && view.dom.getClientRects().length) {
    if (!view.dom.inert) {
      view.focus();
      if (document.activeElement === view.dom || view.dom.contains(document.activeElement)) return;
    }
    if (isLazyLoading()) {
      const stop = subscribeLazyLoading(() => {
        if (isLazyLoading()) return;
        stop();
        queueMicrotask(() => {
          const state = useStore.getState();
          if (!state.modal && !getOpenModalCount() && state.activeView === view && !view.isDestroyed &&
              !view.dom.inert && pane.classList.contains('active-leaf') &&
              (document.activeElement === pane || document.activeElement === document.body)) view.focus();
        });
      });
    }
  }
  if (pane) focusPaneFallback(pane);
}
const ref0 = (el: Element) => !!el.closest('.modal');

function currentOpener() {
  const active = document.activeElement as HTMLElement | null;
  return active && ref0(active) ? rootOpener : active;
}

const ModalOpener = createContext<HTMLElement | null>(null);

/** Keep the same opener as a lazy dialog moves from loading to content. */
export function ModalFocusScope({ children, opener: explicitOpener }: { children: ReactNode; opener?: HTMLElement | null }) {
  const opener = useRef<HTMLElement | null>(explicitOpener !== undefined ? explicitOpener : currentOpener());
  return <ModalOpener.Provider value={opener.current}>{children}</ModalOpener.Provider>;
}

export function ModalFrame({ title, onClose, children, foot, className = '', labelledBy, closeLabel = 'Close', onKeyDown }: { title?: React.ReactNode; onClose: () => void; children: React.ReactNode; foot?: React.ReactNode; className?: string; labelledBy?: string; closeLabel?: string; onKeyDown?: KeyboardEventHandler<HTMLDivElement> }) {
  const titleId = useId();
  const backdropRef = useRef<HTMLDivElement>(null);
  const ref = useRef<HTMLDivElement>(null);
  // remember what had focus before the modal mounted (read during the first
  // render: by the time effects run an autofocused field inside the modal has it)
  const opener = useContext(ModalOpener);
  const prevFocus = useRef<HTMLElement | null>(opener ?? currentOpener());
  const close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => {
    const prev = prevFocus.current;
    const dialog = ref.current!;
    const backdrop = backdropRef.current;
    if (modalStack.length === 0 && (!rootOpener || !rootOpener.isConnected || ref0(rootOpener))) {
      rootOpener = prev && !ref0(prev) ? prev : null;
    }
    const zIndex = ++nextModalZ;
    if (backdrop) backdrop.style.zIndex = String(zIndex);
    const focus = () => {
      const first = [...dialog.querySelectorAll<HTMLElement>('input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not(.modal-close):not([disabled])')]
        .find(element => element.getClientRects().length);
      (first ?? dialog).focus({ preventScroll: true });
    };
    const entry: ModalEntry = { dialog, focus };
    modalStack.push(entry);
    notifyModalStack();
    focus();
    const isTop = () => modalStack[modalStack.length - 1] === entry;
    let lastFocused = dialog.contains(document.activeElement) ? document.activeElement : null;
    const repairFocus = new MutationObserver(() => {
      if (!isTop() || !lastFocused || lastFocused.isConnected || document.activeElement !== document.body) return;
      const fallback = dialog.querySelector<HTMLElement>('[data-focus-fallback]');
      if (fallback?.getClientRects().length) fallback.focus({ preventScroll: true });
      else focus();
    });
    repairFocus.observe(dialog, { childList: true, subtree: true });
    const containFocus = (event: FocusEvent) => {
      if (event.target instanceof Element && dialog.contains(event.target)) lastFocused = event.target;
      if (!isTop() || !(event.target instanceof Node) || dialog.contains(event.target)) return;
      if (event.target instanceof Element && event.target.closest('[role="dialog"][aria-modal="true"]')) return;
      focus();
    };
    document.addEventListener('focusin', containFocus);
    const onKey = (e: KeyboardEvent) => {
      if (!isTop()) return;
      if (e.key === 'Escape') {
        e.stopImmediatePropagation();
        e.stopPropagation();
        close.current();
      }
      if (e.key === 'Tab' && ref.current) {
        const f = [...ref.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter((x) => x.offsetParent);
        if (!f.length) return;
        if (e.shiftKey && (document.activeElement === f[0] || document.activeElement === dialog)) {
          e.preventDefault();
          f[f.length - 1].focus();
        } else if (!e.shiftKey && document.activeElement === f[f.length - 1]) {
          e.preventDefault();
          f[0].focus();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      repairFocus.disconnect();
      document.removeEventListener('focusin', containFocus);
      const index = modalStack.indexOf(entry);
      if (index >= 0) modalStack.splice(index, 1);
      if (modalStack.length === 0) nextModalZ = 100;
      notifyModalStack();
      if (modalStack.length > 0) {
        const top = modalStack[modalStack.length - 1];
        if (!(document.activeElement instanceof Node) || !top.dialog.contains(document.activeElement)) top.focus();
      } else if (!useStore.getState().modal) {
        const loadingTarget = [...document.querySelectorAll<HTMLElement>(
          '[data-panel-loading], [data-overlay-loading], .active-leaf [data-view-loading]',
        )].find(element => element.getClientRects().length);
        if (loadingTarget) {
          rootOpener = null;
          loadingTarget.focus({ preventScroll: true });
        } else {
          const target = rootOpener && rootOpener.isConnected && !ref0(rootOpener) ? rootOpener : prev;
          rootOpener = null;
          restoreFocus(target);
          const verify = () => {
            if (modalStack.length > 0 || useStore.getState().modal) return;
            const active = document.activeElement;
            if (!active || active === document.body || active === document.documentElement || !active.isConnected) {
              restoreFocus(target);
            }
          };
          queueMicrotask(verify);
          requestAnimationFrame(verify);
        }
      }
    };
  }, []);
  return (
    <div className="modal-backdrop" ref={backdropRef} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${className}`} role="dialog" aria-modal="true" aria-labelledby={labelledBy || (title ? titleId : undefined)} tabIndex={-1} ref={ref} onKeyDown={onKeyDown}>
        {title && (
          <div className="modal-head">
            <span id={titleId} className="grow">
              {title}
            </span>
            <button className="icon-btn modal-close" aria-label={closeLabel} onClick={onClose}>
              <X size={16} />
            </button>
          </div>
        )}
        {children}
        {foot && <div className="modal-foot">{foot}</div>}
      </div>
    </div>
  );
}
