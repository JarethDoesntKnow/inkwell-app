import type { EditorView } from 'prosemirror-view';
import { TextSelection } from 'prosemirror-state';
import { categoryLabel, elementResolver, entityNodeId, tagElement, tagRecord } from '@inkwell/shared/modules/breakdown';
import { readMeta } from '@inkwell/shared/kernel';
import type { DocConnection } from '../../kernel/sync/connections.js';
import { tagEverywhere } from '#modules/tagging-filters';
import { useStore } from '../../lib/store.js';
import { openEntity } from '../../core/graph/navigation.js';
import { requestTagBubble } from './tagBubbleRequest.js';
import { removeTag, tagSelectionAs, tagTarget, type TagAt } from './tagging.js';

export const LAST_CATEGORY = 'inkwell:breakdown:lastCategory';

/** Opens the breakdown tagger for the selected words, turning breakdown mode on if needed. */
export function openTagBubble(view: EditorView | null, opener?: HTMLElement) {
  const s = useStore.getState();
  if (!view) return s.toast('Open a script first.');
  if (view.isDestroyed || !view.editable) return;
  if (!tagTarget(view)) return s.toast('Select the words to tag first.');
  if (!view.hasFocus()) view.focus();
  if (!s.prefs.extensions['breakdown.mode']?.value) s.setPrefs({ extensions: { ...s.prefs.extensions, 'breakdown.mode': { version: 1, value: true } } });
  requestTagBubble(view, opener ?? view.dom);
}

export function applyBreakdownTag(view: EditorView, conn: DocConnection, pconn: DocConnection | null, category: string, name: string) {
  const target = tagTarget(view);
  if (!target || !view.editable || conn.readOnly) return false;
  const toast = useStore.getState().toast;
  const r = tagSelectionAs(view, conn.ydoc, pconn && !pconn.readOnly ? pconn.ydoc : null, category, name);
  if (!r.ok) {
    toast(r.error, 'error');
    return false;
  }
  localStorage.setItem(LAST_CATEGORY, category);
  const text = target.text;
  const el = tagElement(r.tag, text);
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, Math.min(target.to, view.state.doc.content.size))));
  view.focus();
  toast(`Tagged “${text.length > 40 ? text.slice(0, 40) + '…' : text}” as ${categoryLabel(category)}: ${el.name}.`, 'success', {
    label: 'Tag every occurrence',
    run: () => {
      const n = tagEverywhere(r.tag.id, text);
      toast(`Tagged ${n} occurrence${n === 1 ? '' : 's'} of “${text}”.`, 'success');
    },
  });
  return true;
}

/** Each tag with its element's current name, and the element record it resolves to. */
export function resolveBreakdownTags(conn: DocConnection, pconn: DocConnection | null) {
  const res = pconn ? elementResolver(pconn.ydoc) : null;
  const recordIds = new Map<string, string>();
  const tags = (readMeta(conn.ydoc).tags || []).map((t) => {
    const r = res ? tagRecord(res, t) : undefined;
    if (r?.id) recordIds.set(t.id, r.id);
    return r ? { ...t, name: r.name } : t;
  });
  return { tags, recordIds };
}

/** Tagged ranges with their elements, and actions that open the element (by identity, not by name) or remove the tag. */
export function breakdownTagsAt(view: EditorView, ranges: TagAt[], { tags, recordIds }: ReturnType<typeof resolveBreakdownTags>) {
  return ranges.flatMap((t) => {
    const def = tags.find((d) => d.id === t.id);
    if (!def) return [];
    const element = tagElement(def, view.state.doc.textBetween(t.from, t.to, ' '));
    const id = recordIds.get(t.id);
    const nodeId = id && element.category !== 'cast' && element.category !== 'locations' ? `element:${id}` : entityNodeId(element.category, element.name);
    return [{ ...t, def, element, open: () => openEntity(nodeId), remove: () => { removeTag(view, t.id, t.from, t.to); view.focus(); } }];
  });
}
