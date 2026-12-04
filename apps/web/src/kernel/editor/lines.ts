import { type EditorState, TextSelection, type Transaction } from 'prosemirror-state';
import type { Node as PMNode } from 'prosemirror-model';
import { newId, screenplaySchema as schema } from '@inkwell/shared/kernel';

export interface LineCtx {
  node: PMNode;
  pos: number; // position before the line node
  depth: number;
  inColumns: boolean;
  columnPos?: number;
  columnsPos?: number;
}

export function currentLine(state: EditorState): LineCtx | null {
  const { $from } = state.selection;
  for (let d = $from.depth; d >= 0; d--) {
    const n = $from.node(d);
    if (n.type === schema.nodes.line) {
      const inColumns = d >= 3;
      return { node: n, pos: $from.before(d), depth: d, inColumns, columnPos: inColumns ? $from.before(d - 1) : undefined, columnsPos: inColumns ? $from.before(d - 2) : undefined };
    }
  }
  return null;
}

export function lineAt(doc: PMNode, pos: number): LineCtx | null {
  const $p = doc.resolve(Math.min(pos, doc.content.size));
  for (let d = $p.depth; d >= 0; d--) {
    const n = $p.node(d);
    if (n.type === schema.nodes.line) return { node: n, pos: $p.before(d), depth: d, inColumns: d >= 3 };
  }
  return null;
}

export function lineNode(type: string, text = '', attrs: Record<string, unknown> = {}) {
  return schema.nodes.line.create({ id: newId('l'), type, ...attrs }, text ? schema.text(text) : null);
}

export function selectLineById(state: EditorState, lineId: string): Transaction | null {
  let found = -1;
  state.doc.descendants((n, pos) => {
    if (found >= 0) return false;
    if (n.type === schema.nodes.line && n.attrs.id === lineId) {
      found = pos;
      return false;
    }
    return true;
  });
  if (found < 0) return null;
  return state.tr.setSelection(TextSelection.create(state.doc, found + 1)).scrollIntoView();
}

export function linePosById(doc: PMNode, lineId: string): number {
  let found = -1;
  doc.descendants((n, pos) => {
    if (found >= 0) return false;
    if (n.type === schema.nodes.line && n.attrs.id === lineId) {
      found = pos;
      return false;
    }
    return true;
  });
  return found;
}

/** Top-level index range [start, end) of the scene containing top-level index i. */
export function sceneRange(doc: PMNode, i: number): [number, number] {
  let s = i;
  while (s > 0 && !(doc.child(s).type === schema.nodes.line && doc.child(s).attrs.type === 'scene')) s--;
  let e = s + 1;
  while (e < doc.childCount && !(doc.child(e).type === schema.nodes.line && (doc.child(e).attrs.type === 'scene' || (doc.child(e).attrs.type === 'section' && (doc.child(e).attrs.level || 1) <= 2)))) e++;
  return [s, e];
}

export function topPos(doc: PMNode, i: number): number {
  let p = 0;
  for (let k = 0; k < i; k++) p += doc.child(k).nodeSize;
  return p;
}
