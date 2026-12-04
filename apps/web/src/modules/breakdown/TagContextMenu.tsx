import { useMenuPosition } from '../../kernel/ui/useMenuPosition.js';
import { useEffect, useLayoutEffect, useRef } from 'react';
import type { EditorState } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { BREAKDOWN_CATEGORIES, categoryLabel } from '@inkwell/shared/modules/breakdown';
import type { DocConnection } from '../../kernel/sync/connections.js';
import { useStore } from '../../lib/store.js';
import { applyBreakdownTag, breakdownTagsAt, openTagBubble, resolveBreakdownTags } from './tagActions.js';
import { suggestName, type TagAt, type TagTarget } from './tagging.js';

export type TagMenu = { x: number; y: number; state: EditorState } & (
  | { text: string; target: TagTarget | null }
  | { ranges: TagAt[] }
);

export function TagContextMenu({ menu, view, conn, pconn, onClose }: {
  menu: TagMenu; view: EditorView; conn: DocConnection; pconn: DocConnection | null; onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const current = menu.state.doc === view.state.doc && (!('text' in menu) || menu.state.selection.eq(view.state.selection));
  useMenuPosition(ref, current ? menu : null);
  const restoreFocus = () => { if (!view.isDestroyed) view.focus(); };
  const act = (run: () => void, focus = true) => {
    onClose();
    if (!current || view.isDestroyed || !view.editable || conn.readOnly) return;
    if (focus) restoreFocus();
    run();
  };

  useLayoutEffect(() => {
    if (!current) return onClose();
    const box = ref.current!;
    box.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });
  }, [menu, current, onClose]);

  useEffect(() => {
    const outside = (e: Event) => {
      if (e.target instanceof Node && ref.current?.contains(e.target)) return;
      onClose();
    };
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('scroll', outside, true);
    window.addEventListener('resize', onClose);
    return () => {
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('scroll', outside, true);
      window.removeEventListener('resize', onClose);
    };
  }, [onClose]);

  if (!current) return null;
  const item = (label: string, run: () => void, color?: string, focus?: boolean) => (
    <button key={label} type="button" role="menuitem" tabIndex={-1} className="menu-item" onClick={() => act(run, focus)}>
      {color && <span className="dot" style={{ background: color }} />}
      {label}
    </button>
  );
  const target = 'text' in menu ? menu.target : null;
  const existing = 'ranges' in menu ? breakdownTagsAt(view, menu.ranges, resolveBreakdownTags(conn, pconn)) : [];
  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      useStore.getState().toast('Could not copy the selected text.', 'error');
    }
  };

  return (
    <div ref={ref} className="context-menu tag-context-menu" role="menu" aria-label="Breakdown tagging"
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) onClose(); }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onClose();
          restoreFocus();
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          e.stopPropagation();
          const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'));
          const index = items.indexOf(document.activeElement as HTMLElement);
          items[(index + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
        }
      }}
    >
      {'text' in menu ? (
        <>
          <div className="menu-title" aria-hidden="true">“{menu.text.trim() || menu.text}”</div>
          {target && (
            <div role="group" aria-label="Tag as">
              <div className="menu-title" aria-hidden="true">Tag as</div>
              {BREAKDOWN_CATEGORIES.map((c) => item(c.label, () => applyBreakdownTag(view, conn, pconn, c.id, suggestName(c.id, target.text)), c.color))}
              {item('Tag with a different name…', () => openTagBubble(view))}
            </div>
          )}
          {target && <div className="menu-sep" role="separator" />}
          {item('Copy', () => copy(menu.text))}
        </>
      ) : existing.map((t) => (
        <div key={t.id} role="group" aria-label={`${categoryLabel(t.element.category)}: ${t.element.name}`}>
          <div className="menu-title" aria-hidden="true"><span className="dot" style={{ background: t.def.color }} /> {categoryLabel(t.element.category)} · {t.element.name}</div>
          {item('Open element', t.open, undefined, false)}
          {item('Remove tag', t.remove)}
        </div>
      ))}
      <div className="menu-sep" role="separator" />
      <div className="menu-title faint">Shift+right-click for the browser menu</div>
    </div>
  );
}
