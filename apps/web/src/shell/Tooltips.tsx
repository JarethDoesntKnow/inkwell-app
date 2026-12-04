import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

type Hint = { target: Element; text: string };
const TARGETS = '[data-tooltip], button[aria-label]:not([title]), [role="tab"][aria-label]:not([title])';

/** One delegated layer keeps hints out of clipped sidebars and avoids per-control timers. */
export function Tooltips() {
  const id = useId();
  const [hint, setHint] = useState<Hint | null>(null);
  const [position, setPosition] = useState({ left: 0, top: 0 });
  const bubble = useRef<HTMLDivElement>(null);
  const active = useRef<Hint | null>(null);
  const opening = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const closing = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const dismissed = useRef<Element | null>(null);
  const touch = useRef(false);
  const visible = useRef(false);
  const cancelOpening = () => {
    clearTimeout(opening.current);
    opening.current = undefined;
  };
  const cancelTimers = () => {
    cancelOpening();
    clearTimeout(closing.current);
    closing.current = undefined;
  };
  const hide = () => {
    cancelTimers();
    active.current = null;
    visible.current = false;
    setHint(null);
  };

  const deferHide = () => {
    clearTimeout(closing.current);
    closing.current = setTimeout(hide, 120);
  };

  useEffect(() => {
    const candidate = (target: EventTarget | null): Hint | null => {
      if (!(target instanceof Element) || bubble.current?.contains(target)) return null;
      const element = target.closest(TARGETS);
      if (!element || element.closest('[data-tooltip-skip]')) return null;
      const text = (element.getAttribute('data-tooltip') ?? element.getAttribute('aria-label') ?? '').trim();
      return text ? { target: element, text } : null;
    };
    const reveal = (next: Hint) => {
      opening.current = undefined;
      if (next.target.isConnected) {
        visible.current = true;
        setHint(next);
      }
    };
    const show = (next: Hint, immediate = false) => {
      if (next.target === dismissed.current) return;
      clearTimeout(closing.current);
      if (active.current?.target === next.target && active.current.text === next.text) {
        if (immediate) {
          cancelOpening();
          reveal(next);
        } else if (!visible.current && !opening.current) opening.current = setTimeout(() => reveal(next), 350);
        return;
      }
      cancelOpening();
      active.current = next;
      visible.current = false;
      setHint(null);
      if (immediate) reveal(next);
      else opening.current = setTimeout(() => reveal(next), 350);
    };
    let dragging = false;
    let pointerPress = false;
    const over = (event: PointerEvent) => {
      if (event.pointerType === 'touch' || dragging || event.buttons) return;
      if (event.target instanceof Node && bubble.current?.contains(event.target)) {
        clearTimeout(closing.current);
        return;
      }
      const next = candidate(event.target);
      if (next) show(next);
    };
    const out = (event: PointerEvent) => {
      const related = event.relatedTarget instanceof Node ? event.relatedTarget : null;
      if (related && (active.current?.target.contains(related) || bubble.current?.contains(related))) return;
      if (dismissed.current && event.target instanceof Node && dismissed.current.contains(event.target) && !(related && dismissed.current.contains(related))) dismissed.current = null;
      if (active.current?.target === document.activeElement && visible.current) return;
      cancelOpening();
      deferHide();
    };
    const focus = (event: FocusEvent) => {
      if (touch.current || dragging || pointerPress) return;
      const next = candidate(event.target);
      if (next) show(next, true);
      else hide();
    };
    const blur = () => {
      dismissed.current = null;
      hide();
    };
    const dismiss = () => {
      dismissed.current = active.current?.target ?? null;
      hide();
    };
    const down = (event: PointerEvent) => {
      touch.current = event.pointerType === 'touch';
      pointerPress = true;
      dismissed.current = candidate(event.target)?.target ?? active.current?.target ?? null;
      hide();
    };
    const dragStart = () => {
      dragging = true;
      dismiss();
    };
    const up = () => {
      pointerPress = false;
    };
    const dragEnd = () => {
      dragging = false;
      pointerPress = false;
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Tab') { touch.current = false; pointerPress = false; }
      if (event.key === 'Escape' || event.key === 'Enter' || event.key === ' ') dismiss();
    };
    const scroll = (event: Event) => {
      if (event.target instanceof Node && bubble.current?.contains(event.target)) return;
      if (active.current?.target === document.activeElement && visible.current) return;
      hide();
    };
    document.addEventListener('pointerover', over, true);
    document.addEventListener('pointerout', out, true);
    document.addEventListener('focusin', focus, true);
    document.addEventListener('focusout', blur, true);
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('pointerup', up, true);
    document.addEventListener('pointercancel', up, true);
    document.addEventListener('dragstart', dragStart, true);
    document.addEventListener('dragend', dragEnd, true);
    document.addEventListener('drop', dragEnd, true);
    document.addEventListener('click', dismiss, true);
    document.addEventListener('keydown', key, true);
    document.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', hide);
    return () => {
      cancelTimers();
      document.removeEventListener('pointerover', over, true);
      document.removeEventListener('pointerout', out, true);
      document.removeEventListener('focusin', focus, true);
      document.removeEventListener('focusout', blur, true);
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('pointerup', up, true);
      document.removeEventListener('pointercancel', up, true);
      document.removeEventListener('dragstart', dragStart, true);
      document.removeEventListener('dragend', dragEnd, true);
      document.removeEventListener('drop', dragEnd, true);
      document.removeEventListener('click', dismiss, true);
      document.removeEventListener('keydown', key, true);
      document.removeEventListener('scroll', scroll, true);
      window.removeEventListener('resize', hide);
    };
  }, []);

  useLayoutEffect(() => {
    if (!hint || !bubble.current) return;
    const { target } = hint;
    const rect = target.getBoundingClientRect(),
      bounds = bubble.current.getBoundingClientRect();
    const ribbon = !!target.closest('.ribbon') && window.innerWidth > 760;
    // The right edge of the workspace holds the pane actions. Keep the
    // right sidebar's tab hints below their tabs so those actions stay usable.
    const panel = target.closest('.sidebar-tabs')?.closest('.sidebar.left')?.getBoundingClientRect();
    const beside = panel ? panel.right + 8 : undefined;
    const outsidePanel = beside !== undefined && beside + bounds.width <= innerWidth - 8;
    let left = outsidePanel ? beside : ribbon ? rect.right + 8 : rect.left + (rect.width - bounds.width) / 2;
    let top = ribbon || outsidePanel ? rect.top + (rect.height - bounds.height) / 2 : rect.bottom + 8;
    if (!ribbon && !outsidePanel && top + bounds.height > innerHeight - 8) top = rect.top - bounds.height - 8;
    left = Math.max(8, Math.min(left, innerWidth - bounds.width - 8));
    top = Math.max(8, Math.min(top, innerHeight - bounds.height - 8));
    setPosition({ left, top });
    const descriptions = new Set((target.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean));
    descriptions.add(id);
    target.setAttribute('aria-describedby', [...descriptions].join(' '));
    const observer = new MutationObserver(() => {
      if (!target.isConnected) hide();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      const remaining = (target.getAttribute('aria-describedby') || '').split(/\s+/).filter((value) => value && value !== id);
      if (remaining.length) target.setAttribute('aria-describedby', remaining.join(' '));
      else target.removeAttribute('aria-describedby');
    };
  }, [hint, id]);

  if (!hint) return null;
  return createPortal(
    <div
      ref={bubble}
      id={id}
      role="tooltip"
      className="inkwell-tooltip"
      style={position}
      onPointerEnter={() => clearTimeout(closing.current)}
      onPointerLeave={(event) => {
        if (hint.target === document.activeElement) return;
        if (!(event.relatedTarget instanceof Node) || !hint.target.contains(event.relatedTarget)) deferHide();
      }}
    >
      {hint.text}
    </div>,
    // inside the landmark the control is in, so screen readers find it in context (it is positioned
    // against the viewport, so where it sits in the page changes nothing on screen)
    hint.target.closest<HTMLElement>('[role="dialog"], dialog, main, nav, aside, header, footer') || document.body,
  );
}
