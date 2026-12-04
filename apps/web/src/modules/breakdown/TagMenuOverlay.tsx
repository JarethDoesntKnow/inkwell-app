import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { TextSelection } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import type { EditorOverlayContext } from '../../core/modules/api.js';
import { addEditorContextMenu } from '../../kernel/editor/contextMenu.js';
import { useDoc } from '../../kernel/sync/useDoc.js';
import { useStore } from '../../lib/store.js';
import { TagContextMenu, type TagMenu } from './TagContextMenu.js';
import { tagsAt, tagTarget } from './tagging.js';

/**
 * Right-click (or the ContextMenu / Shift+F10 key) on selected words offers to
 * tag them; on tagged words, to open the element or remove the tag.
 */
export default function TagMenuOverlay({ view, conn, canEdit }: EditorOverlayContext) {
  const projectId = useStore((s) => s.projectId);
  const pconn = useDoc(canEdit && projectId ? `project:${projectId}` : null);
  const [menu, setMenu] = useState<TagMenu | null>(null);
  const close = useCallback(() => setMenu(null), []);
  const canEditRef = useRef(canEdit);
  canEditRef.current = canEdit;

  useLayoutEffect(() => {
    if (canEdit || !menu) return;
    close();
    if (!view.isDestroyed && document.activeElement === document.body) view.focus();
  }, [canEdit, menu, view, close]);

  useEffect(() => addEditorContextMenu(view, (v: EditorView, event?: MouseEvent) => {
    setMenu(null);
    if (event?.shiftKey || !canEditRef.current || !v.editable) return false;
    const { state } = v;
    const { selection } = state;
    const { left: x, bottom: y } = event ? { left: event.clientX, bottom: event.clientY } : v.coordsAtPos(selection.head);
    const base = { x, y, state };
    if (selection instanceof TextSelection && !selection.empty) {
      if (event) {
        // only a right-click on the selected words themselves
        const start = v.domAtPos(selection.from, 1);
        const end = v.domAtPos(selection.to, -1);
        const range = document.createRange();
        range.setStart(start.node, start.offset);
        range.setEnd(end.node, end.offset);
        if (!Array.from(range.getClientRects()).some((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)) return false;
      }
      const text = state.doc.textBetween(selection.from, selection.to, '\n');
      if (!text) return false;
      setMenu({ ...base, text, target: tagTarget(v) });
    } else if (selection.empty) {
      const tag = event && event.target instanceof Element ? event.target.closest('.tag') : null;
      const hit = event ? tag && v.posAtCoords({ left: x, top: y }) : { pos: selection.head };
      if (!hit) return false;
      const at = state.doc.resolve(hit.pos);
      if (!at.parent.inlineContent) return false;
      const ranges = tagsAt(v, new TextSelection(at));
      if (!ranges.length) return false;
      setMenu({ ...base, ranges });
    } else return false;
    event?.preventDefault();
    return true;
  }), [view]);

  if (!menu || !canEdit) return null;
  return <TagContextMenu menu={menu} view={view} conn={conn} pconn={pconn} onClose={close} />;
}
