import { setLineType } from '../../kernel/editor/setLineType.js';
import { type Command, TextSelection, type Transaction } from 'prosemirror-state';
import type { Node as PMNode } from 'prosemirror-model';
import { type Format, elementFormat, looksLikeSceneHeading } from '@inkwell/shared/modules/formatting';
import { newId, screenplaySchema as schema } from '@inkwell/shared/kernel';

import { currentLine, lineNode, type LineCtx } from '../../kernel/editor/lines.js';

const EMPTY_ENTER: Record<string, string> = { character: 'action', dialogue: 'action', parenthetical: 'dialogue', action: 'scene', scene: 'character', transition: 'scene', shot: 'action', lyrics: 'action', note: 'action', synopsis: 'action', section: 'scene', centered: 'action', video: 'audio', audio: 'video', text: 'text' };
const STRUCTURAL_TYPES = new Set(['synopsis', 'note', 'section', 'scene']);

function insertLineAfter(tr: Transaction, l: LineCtx, type: string, text = ''): Transaction {
  const at = l.pos + l.node.nodeSize;
  const node = lineNode(type, text);
  tr.insert(at, node);
  const cursor = type === 'parenthetical' && text === '()' ? at + 2 : at + 1 + text.length;
  tr.setSelection(TextSelection.create(tr.doc, cursor));
  return tr;
}

/** An all-caps line ending in "TO:" (or FADE OUT. / CUT TO BLACK.) is a transition. */
function transitionLike(text: string): boolean {
  const t = text.trim();
  return t.length <= 30 && t === t.toUpperCase() && (/^[A-Z0-9 .'’-]+ TO:$/.test(t) || /^(FADE OUT|FADE TO BLACK|CUT TO BLACK|FADE IN)[.:]$/.test(t));
}

/** A short all-caps action line followed by Enter is almost always a character cue. */
function cueLike(text: string): boolean {
  const t = text.trim();
  return t.length > 0 && t.length <= 38 && /[A-Z]/.test(t) && t === t.toUpperCase() && !/[.!?:]$/.test(t) && !looksLikeSceneHeading(t);
}

export function enterCommand(getFormat: () => Format): Command {
  return (state, dispatch) => {
    const l = currentLine(state);
    if (!l) return false;
    const f = getFormat();
    const { $from, empty } = state.selection;
    if (!empty) return false; // let the default (and revision tracker) delete first
    const text = l.node.textContent;
    const type = l.node.attrs.type as string;
    const off = $from.parentOffset;
    const atEnd = off === l.node.content.size;
    if (!dispatch) return true;
    let tr = state.tr;
    if (!text.replace(/[\s\u200b\ufeff]+/g, '')) {
      if (l.inColumns) {
        // empty line in a column: leave the column block
        const columns = state.doc.resolve(l.pos).node(l.depth - 2);
        const colsPos = state.doc.resolve(l.pos).before(l.depth - 2);
        const column = state.doc.resolve(l.pos).node(l.depth - 1);
        if (column.childCount > 1) tr = tr.delete(l.pos, l.pos + l.node.nodeSize);
        const after = tr.mapping.map(colsPos + columns.nodeSize);
        tr.insert(after, lineNode('action'));
        tr.setSelection(TextSelection.create(tr.doc, after + 1));
        dispatch(tr.scrollIntoView());
        return true;
      }
      const next = EMPTY_ENTER[type] || 'action';
      if (l.node.content.size > 0) tr = tr.delete(l.pos + 1, l.pos + 1 + l.node.content.size);
      dispatch(tr.setNodeMarkup(l.pos, undefined, { ...l.node.attrs, type: next }).scrollIntoView());
      return true;
    }
    if (type === 'parenthetical' && (atEnd || (text.endsWith(')') && off >= text.length - 1))) {
      dispatch(insertLineAfter(tr, l, 'dialogue').scrollIntoView());
      return true;
    }
    if (atEnd) {
      if (type === 'action' && transitionLike(text)) {
        tr = tr.setNodeMarkup(l.pos, undefined, { ...l.node.attrs, type: 'transition' });
        dispatch(insertLineAfter(tr, l, 'scene').scrollIntoView());
        return true;
      }
      if (type === 'action' && cueLike(text)) {
        tr = tr.setNodeMarkup(l.pos, undefined, { ...l.node.attrs, type: 'character' });
        dispatch(insertLineAfter(tr, l, 'dialogue').scrollIntoView());
        return true;
      }
      const next = elementFormat(f, type).next || 'action';
      dispatch(insertLineAfter(tr, l, next).scrollIntoView());
      return true;
    }
    if (off === 0) {
      // Insert a blank line above and place the caret inside it so the writer can
      // type immediately (and a second Enter cycles state instead of adding blanks).
      // Structural/outline lines (synopsis, note, section, scene) open as action.
      const blank = lineNode(STRUCTURAL_TYPES.has(type) ? 'action' : type);
      tr.insert(l.pos, blank);
      tr.setSelection(TextSelection.create(tr.doc, l.pos + 1));
      dispatch(tr.scrollIntoView());
      return true;
    }
    tr.split($from.pos, 1, [{ type: schema.nodes.line, attrs: { ...l.node.attrs, id: newId('l'), sceneNumber: null, omitted: false, revLine: null, revType: null } }]);
    dispatch(tr.scrollIntoView());
    return true;
  };
}

export function tabCommand(getFormat: () => Format, reverse = false): Command {
  return (state, dispatch) => {
    const l = currentLine(state);
    if (!l) return false;
    const f = getFormat();
    const type = l.node.attrs.type as string;
    const text = l.node.textContent;
    const e = elementFormat(f, type);
    if (!reverse && type === 'dialogue' && text && state.selection.empty && state.selection.$from.parentOffset === l.node.content.size) {
      if (dispatch) dispatch(insertLineAfter(state.tr, l, 'parenthetical', '()').scrollIntoView());
      return true;
    }
    const next = (reverse ? e.shiftTab : e.tab) || 'action';
    return setLineType(next)(state, dispatch);
  };
}

/** Toggle dual dialogue for the speech at the cursor and the one before it. */
export const toggleDualDialogue: Command = (state, dispatch) => {
  const l = currentLine(state);
  if (!l) return false;
  const $p = state.doc.resolve(l.pos);
  if (l.inColumns) {
    // unwrap
    const colsPos = $p.before(l.depth - 2);
    const cols = $p.node(l.depth - 2);
    if (dispatch) {
      const lines: PMNode[] = [];
      cols.forEach((col) => col.forEach((ln) => lines.push(ln)));
      // restructuring, not an edit of words: never tracked as deletions
      dispatch(state.tr.replaceWith(colsPos, colsPos + cols.nodeSize, lines).setMeta('noTrack', true).scrollIntoView());
    }
    return true;
  }
  // find current speech range at top level
  const doc = state.doc;
  const idx = $p.index(0);
  const isSpeech = (n: PMNode | null | undefined) => !!n && n.type === schema.nodes.line && ['dialogue', 'parenthetical', 'lyrics'].includes(n.attrs.type);
  const speechAt = (i: number): [number, number] | null => {
    let s = i;
    while (s >= 0 && isSpeech(doc.child(s))) s--;
    if (s < 0 || doc.child(s).type !== schema.nodes.line || doc.child(s).attrs.type !== 'character') return null;
    let e = s + 1;
    while (e < doc.childCount && isSpeech(doc.child(e))) e++;
    return [s, e];
  };
  const cur = speechAt(idx);
  if (!dispatch) return true;
  const posOf = (i: number) => {
    let p = 0;
    for (let k = 0; k < i; k++) p += doc.child(k).nodeSize;
    return p;
  };
  if (!cur) {
    // insert an empty dual-dialogue block after the current line
    const at = l.pos + l.node.nodeSize;
    const col = () => schema.nodes.column.create(null, [lineNode('character'), lineNode('dialogue')]);
    const block = schema.nodes.columns.create({ id: newId('c'), variant: 'dual' }, [col(), col()]);
    const tr = state.tr.insert(at, block);
    tr.setSelection(TextSelection.create(tr.doc, at + 3));
    dispatch(tr.scrollIntoView());
    return true;
  }
  const prev = cur[0] > 0 ? speechAt(cur[0] - 1) : null;
  const a = prev || cur;
  const b = prev ? cur : null;
  const slice = (r: [number, number]) => {
    const out: PMNode[] = [];
    for (let k = r[0]; k < r[1]; k++) out.push(doc.child(k));
    return out;
  };
  const colA = schema.nodes.column.create(null, slice(a));
  const colB = schema.nodes.column.create(null, b ? slice(b) : [lineNode('character'), lineNode('dialogue')]);
  const from = posOf(a[0]);
  const to = posOf((b || a)[1]);
  const tr = state.tr.replaceWith(from, to, schema.nodes.columns.create({ id: newId('c'), variant: 'dual' }, [colA, colB]));
  dispatch(tr.setMeta('noTrack', true).scrollIntoView());
  return true;
};

/** Insert an A/V row or a multi-column row. */
export function insertColumns(variant: 'av' | 'multi', count = 2): Command {
  return (state, dispatch) => {
    const l = currentLine(state);
    const at = l ? (l.inColumns ? state.doc.resolve(l.pos).after(l.depth - 2) : l.pos + l.node.nodeSize) : state.doc.content.size;
    if (dispatch) {
      const types = variant === 'av' ? ['video', 'audio'] : Array(count).fill('text');
      const block = schema.nodes.columns.create({ id: newId('c'), variant }, types.map((t) => schema.nodes.column.create(null, [lineNode(t)])));
      const tr = state.tr.insert(at, block);
      tr.setSelection(TextSelection.create(tr.doc, at + 3));
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
}

export function toggleMarkCmd(name: 'bold' | 'italic' | 'underline'): Command {
  return (state, dispatch) => {
    const type = schema.marks[name];
    const { from, to, empty, $from } = state.selection;
    if (empty) {
      if (dispatch) {
        const has = type.isInSet(state.storedMarks || $from.marks());
        dispatch(has ? state.tr.removeStoredMark(type) : state.tr.addStoredMark(type.create()));
      }
      return true;
    }
    if (dispatch) {
      const has = state.doc.rangeHasMark(from, to, type);
      dispatch(has ? state.tr.removeMark(from, to, type) : state.tr.addMark(from, to, type.create()));
    }
    return true;
  };
}
