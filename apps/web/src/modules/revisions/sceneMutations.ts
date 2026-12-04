import * as Y from 'yjs';
import { newId } from '@inkwell/shared/kernel';
import { readMeta } from '@inkwell/shared/kernel';
import type { SceneRevisionPolicy } from '../../kernel/document/mutations.js';

/** The revision draft being tracked, if any: card and outline edits are tracked like editor edits. */
function draftOf(ydoc: Y.Doc): string | null {
  return readMeta(ydoc).revisions?.current || null;
}

type Delta = { insert: string | object; attributes?: Record<string, unknown> }[];
const markOf = (attrs: Record<string, unknown> | undefined, name: string) => Object.entries(attrs || {}).find(([k]) => k === name || k.startsWith(name + '--'))?.[1] as Record<string, unknown> | undefined;

/** Strike every original word of a line in `draft` (this draft's own new words really go). */
function strikeText(t: Y.XmlText, draft: string) {
  const runs: { pos: number; len: number; attrs?: Record<string, unknown> }[] = [];
  let pos = 0;
  for (const d of t.toDelta() as Delta) {
    const len = typeof d.insert === 'string' ? d.insert.length : 1;
    runs.push({ pos, len, attrs: d.attributes });
    pos += len;
  }
  for (let i = runs.length - 1; i >= 0; i--) {
    const r = runs[i];
    if (markOf(r.attrs, 'del')) continue;
    if (markOf(r.attrs, 'rev')?.id === draft) t.delete(r.pos, r.len);
    else t.format(r.pos, r.len, { del: { rev: draft } });
  }
}
function textOf(el: Y.XmlElement): Y.XmlText {
  const first = el.toArray().find((c): c is Y.XmlText => c instanceof Y.XmlText);
  if (first) return first;
  const t = new Y.XmlText();
  el.insert(0, [t]);
  return t;
}
/** The words a reader sees (struck text excluded). */
function visibleText(el: Y.XmlElement): string {
  return (textOf(el).toDelta() as Delta).filter((d) => typeof d.insert === 'string' && !markOf(d.attributes, 'del')).map((d) => d.insert).join('');
}

function isLine(n: unknown, type?: string): n is Y.XmlElement {
  return n instanceof Y.XmlElement && n.nodeName === 'line' && (!type || n.getAttribute('type') === type);
}

function lineEl(type: string, text: string, draft: string | null = null) {
  const el = new Y.XmlElement('line');
  el.setAttribute('id', newId('l'));
  el.setAttribute('type', type);
  if (draft) el.setAttribute('revLine', `${draft}:added`);
  const t = new Y.XmlText();
  if (text) t.insert(0, text, draft ? { rev: { id: draft } } : undefined);
  el.insert(0, [t]);
  return el;
}

/** Replace a line's text; in a draft the old words are struck and the new ones marked. */
function setTextTracked(el: Y.XmlElement, text: string, draft: string | null) {
  if (!draft) return setText(el, text);
  if (visibleText(el) === text) return;
  const t = textOf(el);
  strikeText(t, draft);
  if (text) t.insert(t.length, text, { rev: { id: draft } });
}

function setText(el: Y.XmlElement, text: string) {
  const first = el.toArray()[0];
  if (first instanceof Y.XmlText) {
    first.delete(0, first.length);
    if (text) first.insert(0, text);
    for (const extra of el.toArray().slice(1)) void extra;
    if (el.length > 1) el.delete(1, el.length - 1);
  } else {
    if (el.length) el.delete(0, el.length);
    const t = new Y.XmlText();
    if (text) t.insert(0, text);
    el.insert(0, [t]);
  }
}

const deleteTracked: SceneRevisionPolicy['deleteTracked'] = (nodes, draft) => {
  // in a draft the scene's words are struck (Reject brings them back; Accept removes the lines)
  for (const n of nodes) {
    if (!isLine(n)) {
      if (n instanceof Y.XmlElement) for (const col of n.toArray()) if (col instanceof Y.XmlElement) for (const l of col.toArray()) if (isLine(l)) strikeText(textOf(l), draft);
      continue;
    }
    // lines with no words at all go with the scene when it is accepted
    if (!textOf(n).length) n.setAttribute('revLine', `${draft}:deleted`);
    else strikeText(textOf(n), draft);
  }
};

export const sceneRevisionPolicy: SceneRevisionPolicy = { draftOf, line: lineEl, replaceText: setTextTracked, deleteTracked };
