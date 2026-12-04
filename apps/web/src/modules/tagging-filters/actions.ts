import { screenplaySchema as schema } from '@inkwell/shared/kernel';
import type { FilterSpec } from '@inkwell/shared/kernel';
import type { Command } from '../../core/modules/api.js';
import { useStore } from '../../lib/store.js';
import { currentLine } from '../../kernel/editor/lines.js';

export function applyTag(tagId: string) {
  const v = useStore.getState().activeView;
  if (!v) return;
  let { from, to } = v.state.selection;
  if (from === to) {
    const l = currentLine(v.state);
    if (!l) return;
    from = l.pos + 1;
    to = l.pos + 1 + l.node.content.size;
  }
  const has = (() => {
    let h = false;
    v.state.doc.nodesBetween(from, to, (n) => {
      if (n.isText && n.marks.some((m) => m.type === schema.marks.tag && m.attrs.id === tagId)) h = true;
    });
    return h;
  })();
  const tr = v.state.tr;
  if (has) tr.removeMark(from, to, schema.marks.tag.create({ id: tagId }));
  else tr.addMark(from, to, schema.marks.tag.create({ id: tagId }));
  v.dispatch(tr.setMeta('noTrack', true));
  v.focus();
}

/** Apply a tag to every whole-word occurrence of `text` in the active script. */
export function tagEverywhere(tagId: string, text: string): number {
  const v = useStore.getState().activeView;
  if (!v || !text.trim()) return 0;
  const re = new RegExp(`\\b${text.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi');
  const tr = v.state.tr;
  let n = 0;
  v.state.doc.descendants((node, pos) => {
    if (node.type !== schema.nodes.line) return true;
    if (['character', 'note', 'synopsis', 'section'].includes(node.attrs.type)) return false;
    const t = node.textContent;
    let m: RegExpExecArray | null;
    re.lastIndex = 0;
    while ((m = re.exec(t))) {
      tr.addMark(pos + 1 + m.index, pos + 1 + m.index + m[0].length, schema.marks.tag.create({ id: tagId }));
      n++;
    }
    return false;
  });
  if (n) v.dispatch(tr.setMeta('noTrack', true));
  return n;
}

export function setFilter(f: FilterSpec | null) {
  const id = useStore.getState().activeDocId;
  if (!id) return;
  const filters = { ...useStore.getState().filters };
  if (f) filters[id] = f;
  else delete filters[id];
  useStore.setState({ filters });
}


export const taggingFilterCommands: readonly Command[] = [
  { id: 'filter:characters', name: 'Filter: dialogue of selected characters…', category: 'Filter', run: () => window.dispatchEvent(new CustomEvent('inkwell:filter', { detail: 'dialogue' })) },
  { id: 'filter:character-scenes', name: 'Filter: scenes with selected characters…', category: 'Filter', run: () => window.dispatchEvent(new CustomEvent('inkwell:filter', { detail: 'scenes' })) },
  { id: 'filter:non-dialogue', name: 'Filter: non-dialogue only', category: 'Filter', run: () => setFilter({ kind: 'nonDialogue' }) },
  { id: 'filter:shots', name: 'Filter: list of shots', category: 'Filter', run: () => setFilter({ kind: 'shots' }) },
  { id: 'filter:hide-shots', name: 'Filter: hide shots', category: 'Filter', run: () => setFilter({ kind: 'hide', types: ['shot'] }) },
  { id: 'filter:hide-notes', name: 'Filter: hide notes', category: 'Filter', run: () => setFilter({ kind: 'hide', types: ['note', 'synopsis'] }) },
  { id: 'filter:types', name: 'Filter: custom by line type…', category: 'Filter', run: () => window.dispatchEvent(new CustomEvent('inkwell:filter', { detail: 'types' })) },
  { id: 'filter:clear', name: 'Clear filter', category: 'Filter', hotkey: 'Mod-Alt-x', run: () => setFilter(null) },
];
