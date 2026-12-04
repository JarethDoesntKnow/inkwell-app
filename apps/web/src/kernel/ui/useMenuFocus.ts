import { useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from 'react';
import { useMenuPosition } from './useMenuPosition.js';
import { restoreFocus } from './ModalFrame.js';

const itemSelector = '[role="menuitem"]:not([disabled]), button:not([disabled])';

export function useMenuFocus(opener: HTMLElement | SVGElement | null, close: () => void, anchor?: { x: number; y: number } | null, within?: RefObject<Element | null>) {
  const ref = useRef<HTMLDivElement>(null);
  useMenuPosition(ref, anchor, within);
  useLayoutEffect(() => {
    if (opener) ref.current?.querySelector<HTMLElement>(itemSelector)?.focus({ preventScroll: true });
  }, [opener]);

  const dismiss = () => {
    close();
    restoreFocus(opener);
  };
  return {
    ref, dismiss,
    onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        dismiss();
        return;
      }
      if (!['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
      const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(itemSelector));
      if (!items.length) return;
      const index = items.indexOf(document.activeElement as HTMLElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
        ['ArrowDown', 'ArrowRight'].includes(event.key) ? (index + 1) % items.length : (index - 1 + items.length) % items.length;
      event.preventDefault();
      items[next].focus();
    },
  };
}
