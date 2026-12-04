import { useLayoutEffect, useRef, type RefObject } from 'react';

/** Retry control that stays mounted as focusable-inert while retrying and moves focus on success. */
export function RetryButton({
  visible,
  busy,
  label,
  fallbackRef,
  onRetry,
}: {
  visible: boolean;
  busy: boolean;
  label: string;
  fallbackRef?: RefObject<HTMLElement | null>;
  onRetry: () => void;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const hadFocusRef = useRef(false);
  const dialogRef = useRef<HTMLElement | null>(null);
  const wasVisibleRef = useRef(visible);

  useLayoutEffect(() => {
    const button = buttonRef.current;
    if (button) dialogRef.current = button.closest<HTMLElement>('[role="dialog"]');
  });

  useLayoutEffect(() => {
    const prevVisible = wasVisibleRef.current;
    wasVisibleRef.current = visible;
    if (prevVisible && !visible) {
      const active = document.activeElement;
      const dropped = !active || active === document.body || active === document.documentElement || !active.isConnected;
      if (hadFocusRef.current || dropped) {
        const fallback = fallbackRef?.current;
        if (fallback && fallback.isConnected && fallback.getClientRects().length) {
          fallback.focus({ preventScroll: true });
        } else if (dialogRef.current?.isConnected) {
          dialogRef.current.focus({ preventScroll: true });
        }
      }
      hadFocusRef.current = false;
    }
  }, [visible, fallbackRef]);

  if (!visible) return null;
  return (
    <button
      ref={buttonRef}
      type="button"
      className="btn"
      aria-disabled={busy}
      aria-busy={busy}
      onFocus={() => { hadFocusRef.current = true; }}
      onBlur={event => {
        if (event.relatedTarget instanceof HTMLElement && event.relatedTarget !== buttonRef.current) {
          hadFocusRef.current = false;
        }
      }}
      onClick={() => {
        if (busy) return;
        hadFocusRef.current = true;
        onRetry();
      }}
    >
      {label}
    </button>
  );
}
