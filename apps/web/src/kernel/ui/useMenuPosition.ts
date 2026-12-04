import { useLayoutEffect, type RefObject } from 'react';

export function useMenuPosition(
  ref: RefObject<HTMLDivElement | null>,
  anchor: { x: number; y: number } | null | undefined,
  within?: RefObject<Element | null>,
) {
  useLayoutEffect(() => {
    const menu = ref.current;
    if (!menu || !anchor) return;
    const boundary = within?.current;
    const viewport = window.visualViewport;
    const place = () => {
      const rect = boundary?.getBoundingClientRect();
      const viewportLeft = viewport?.offsetLeft ?? 0;
      const viewportTop = viewport?.offsetTop ?? 0;
      const left = Math.max(viewportLeft, rect?.left ?? 0) + 8;
      const top = Math.max(viewportTop, rect?.top ?? 0) + 8;
      const right = Math.min(viewportLeft + (viewport?.width ?? innerWidth), rect?.right ?? Infinity) - 8;
      const bottom = Math.min(viewportTop + (viewport?.height ?? innerHeight), rect?.bottom ?? Infinity) - 8;
      menu.style.boxSizing = 'border-box';
      menu.style.minWidth = '0';
      menu.style.maxWidth = 'min(' + Math.max(0, right - left) + 'px, var(--menu-max-width, 100vw))';
      menu.style.maxHeight = 'min(' + Math.max(0, bottom - top) + 'px, var(--menu-max-height, 100vh))';
      menu.style.overflow = 'auto';
      const { width, height } = menu.getBoundingClientRect();
      const originX = rect?.left ?? 0;
      const originY = rect?.top ?? 0;
      menu.style.left = Math.max(left - originX, Math.min(anchor.x, right - originX - width)) + 'px';
      menu.style.top = Math.max(top - originY, Math.min(anchor.y, bottom - originY - height)) + 'px';
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(menu);
    if (boundary) observer.observe(boundary);
    window.addEventListener('resize', place);
    viewport?.addEventListener('resize', place);
    viewport?.addEventListener('scroll', place);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      viewport?.removeEventListener('resize', place);
      viewport?.removeEventListener('scroll', place);
    };
  }, [ref, anchor, within]);
}
