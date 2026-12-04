import { useEffect } from 'react';
import { useStore } from './store.js';

const MOBILE_QUERY = '(max-width: 760px)';
const KEYBOARD_MIN_SHRINK = 120;
const KEYBOARD_MIN_VIEWPORT = 140;

function isEditorFocus(el: Element | null, alreadyOpen: boolean): boolean {
  if (!el || el.closest('.modal, [role="dialog"]')) return false;
  if (el.closest('.pm-script, .cm-content')) return true;
  // Keeping kb-open active while interacting with toolbar controls avoids flicker
  // when tapping quick-element buttons or opening the line-type selector.
  if (alreadyOpen && el.closest('.editor-toolbar')) return true;
  return false;
}

export function ensureActiveCaretVisible(): void {
  const view = useStore.getState().activeView;
  if (!view || view.isDestroyed) return;
  const scroll = view.dom.closest('.editor-scroll') as HTMLElement | null;
  if (!scroll) return;
  try {
    const caret = view.coordsAtPos(view.state.selection.head);
    const box = scroll.getBoundingClientRect();
    if (box.height <= 0) return;
    const padTop = Math.min(28, box.height * 0.12);
    const padBottom = Math.min(56, box.height * 0.25);
    if (caret.bottom > box.bottom - padBottom) {
      scroll.scrollTop += caret.bottom - (box.top + box.height * 0.45);
    } else if (caret.top < box.top + padTop) {
      scroll.scrollTop -= box.top + padTop - caret.top;
    }
  } catch {
    /* coordsAtPos can throw while a view is tearing down */
  }
}

/**
 * Tracks the mobile virtual keyboard via window.visualViewport and activates a
 * compact keyboard-open writing mode (html.kb-open) that fits the app strictly
 * inside the visible area above the keyboard and hides non-writing chrome.
 */
export function useMobileKeyboard(): void {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const mq = matchMedia(MOBILE_QUERY);
    const root = document.documentElement;
    let blurTimer: ReturnType<typeof setTimeout> | null = null;
    let baselineHeight = Math.max(window.innerHeight, vv.height);

    const clear = () => {
      root.classList.remove('kb-open');
      root.style.removeProperty('--vvh');
      root.style.removeProperty('--vv-top');
    };

    const sync = () => {
      if (blurTimer) {
        clearTimeout(blurTimer);
        blurTimer = null;
      }
      if (!mq.matches) {
        clear();
        return;
      }
      const alreadyOpen = root.classList.contains('kb-open');
      const focused = isEditorFocus(document.activeElement, alreadyOpen);
      // Track the largest viewport height seen while closed (handles orientation changes
      // and browsers where window.innerHeight shrinks alongside visualViewport).
      if (!focused) baselineHeight = Math.max(window.innerHeight, vv.height);
      else if (vv.height > baselineHeight) baselineHeight = vv.height;

      const refHeight = Math.max(window.innerHeight, baselineHeight);
      const shrink = refHeight - vv.height;
      const open = focused && shrink > KEYBOARD_MIN_SHRINK && vv.height >= KEYBOARD_MIN_VIEWPORT;

      if (open) {
        root.style.setProperty('--vvh', `${Math.round(vv.height)}px`);
        root.style.setProperty('--vv-top', `${Math.max(0, Math.round(vv.offsetTop))}px`);
        if (!alreadyOpen) {
          root.classList.add('kb-open');
          requestAnimationFrame(() => ensureActiveCaretVisible());
        } else {
          ensureActiveCaretVisible();
        }
      } else {
        clear();
      }
    };

    const onFocusOut = () => {
      if (blurTimer) clearTimeout(blurTimer);
      blurTimer = setTimeout(sync, 120);
    };

    const onOrientation = () => {
      baselineHeight = Math.max(window.innerHeight, vv.height);
      sync();
    };

    vv.addEventListener('resize', sync);
    vv.addEventListener('scroll', sync);
    document.addEventListener('focusin', sync);
    document.addEventListener('focusout', onFocusOut);
    window.addEventListener('orientationchange', onOrientation);
    mq.addEventListener('change', sync);
    sync();

    return () => {
      if (blurTimer) clearTimeout(blurTimer);
      vv.removeEventListener('resize', sync);
      vv.removeEventListener('scroll', sync);
      document.removeEventListener('focusin', sync);
      document.removeEventListener('focusout', onFocusOut);
      window.removeEventListener('orientationchange', onOrientation);
      mq.removeEventListener('change', sync);
      clear();
    };
  }, []);
}
