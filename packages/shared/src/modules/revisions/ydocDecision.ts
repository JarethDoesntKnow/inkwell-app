import * as Y from 'yjs';
import { FRAGMENT } from '../../kernel/document/keys.js';
import { decideRevType } from './decisions.js';

function walkLines(node: Y.XmlFragment | Y.XmlElement, fn: (line: Y.XmlElement) => void) {
  for (const c of node.toArray()) {
    if (!(c instanceof Y.XmlElement)) continue;
    if (c.nodeName === 'line') fn(c);
    else walkLines(c, fn);
  }
}

function walkText(node: Y.XmlFragment | Y.XmlElement, fn: (t: Y.XmlText) => void) {
  for (const c of node.toArray()) {
    if (c instanceof Y.XmlText) fn(c);
    else if (c instanceof Y.XmlElement) walkText(c, fn);
  }
}

type Delta = { insert: string | object; attributes?: Record<string, unknown> }[];

/**
 * Accept or reject tracked revisions directly on the Yjs document, so
 * collaborators' cursors and undo history stay intact.
 */
export function applyRevisionDecision(ydoc: Y.Doc, mode: 'accept' | 'reject', draftId?: string, origin?: unknown): number {
  const frag = ydoc.getXmlFragment(FRAGMENT);
  const hit = (id: unknown) => id != null && (!draftId || id === draftId);
  let changes = 0;
  const emptied: Y.XmlElement[] = [];
  const joins: Y.XmlElement[] = [];
  ydoc.transact(() => {
    // a column block added in the rejected draft goes as a whole
    if (mode === 'reject') {
      const kids = frag.toArray();
      for (let i = kids.length - 1; i >= 0; i--) {
        const c = kids[i];
        if (!(c instanceof Y.XmlElement) || c.nodeName !== 'columns') continue;
        let added = true;
        walkLines(c, (l) => {
          const [d, k] = safeAttribute(l.getAttribute('revLine')).split(':');
          if (!(k === 'added' && hit(d))) added = false;
          const t = l.toArray().find((x): x is Y.XmlText => x instanceof Y.XmlText);
          for (const r of (t ? t.toDelta() : []) as Delta) {
            const rev = attrKey(r.attributes || {}, 'rev') as { id?: string } | undefined;
            if (attrKey(r.attributes || {}, 'del') || !rev || !hit(rev.id)) added = false;
          }
        });
        if (added && frag.length > 1) {
          frag.delete(i, 1);
          changes++;
        }
      }
    }
    walkLines(frag, (line) => {
      const t = line.toArray().find((c): c is Y.XmlText => c instanceof Y.XmlText);
      const delta = (t ? t.toDelta() : []) as Delta;
      // compute run offsets, then apply from the end so offsets stay valid
      const runs: { pos: number; len: number; attrs: Record<string, unknown> }[] = [];
      let pos = 0;
      for (const d of delta) {
        const len = typeof d.insert === 'string' ? d.insert.length : 1;
        runs.push({ pos, len, attrs: d.attributes || {} });
        pos += len;
      }
      let decidedAny = false;
      for (let i = runs.length - 1; i >= 0; i--) {
        const r = runs[i];
        const rev = attrKey(r.attrs, 'rev') as { id?: string } | undefined;
        const del = attrKey(r.attrs, 'del') as { rev?: string } | undefined;
        // the "added in" and "struck in" marks are decided separately
        const rh = !!rev && hit(rev.id);
        const dh = !!del && hit(del.rev);
        if (!rh && !dh) continue;
        changes++;
        decidedAny = true;
        const drop = (dh && mode === 'accept') || (rh && mode === 'reject');
        if (drop) t!.delete(r.pos, r.len);
        else {
          const names = [...(rh && mode === 'accept' ? ['rev'] : []), ...(dh && mode === 'reject' ? ['del'] : [])];
          if (names.length) t!.format(r.pos, r.len, nullify(r.attrs, names));
        }
      }
      const rt = decideRevType(safeAttribute(line.getAttribute('type')) || 'action', line.getAttribute('revType'), mode, draftId);
      if (rt.changes) {
        changes += rt.changes;
        line.setAttribute('type', rt.type);
        line.setAttribute('revType', rt.history as unknown as string);
      }
      const marker = line.getAttribute('revLine') as string | undefined;
      const [md, kind] = safeAttribute(marker).split(':');
      const lineHit = !!marker && hit(md);
      if (lineHit) changes++;
      const [omitBy, omitKind] = safeAttribute(line.getAttribute('revOmit')).split(':');
      if (omitBy && hit(omitBy)) {
        changes++;
        if (omitKind === 'restored') {
          if (mode === 'reject') line.setAttribute('omitted', true as unknown as string);
        } else if (mode === 'reject') line.setAttribute('omitted', false as unknown as string);
        else if (t && t.length) t.delete(0, t.length); // accepted: the heading keeps only OMITTED
        line.setAttribute('revOmit', null as unknown as string);
      }
      if (lineHit && mode === 'reject' && kind === 'split') joins.push(line);
      else if ((decidedAny || (lineHit && ((mode === 'reject' && kind === 'added') || (mode === 'accept' && kind === 'deleted')))) && (!t || t.length === 0)) emptied.push(line);
      else if (lineHit) line.setAttribute('revLine', null as unknown as string);
    });
    // lines that go are removed first; then each split line joins whatever
    // line is above it by then (its text moves up, with its formatting)
    for (const line of emptied) {
      const parent = line.parent as Y.XmlElement | Y.XmlFragment | null;
      if (!parent) continue;
      const kids = parent.toArray();
      if (kids.length <= 1) {
        // a column, or the whole script, keeps one line: empty it instead
        const t = line.toArray().find((c): c is Y.XmlText => c instanceof Y.XmlText);
        if (t && t.length) t.delete(0, t.length);
        continue;
      }
      const idx = kids.indexOf(line);
      if (idx >= 0) parent.delete(idx, 1);
    }
    for (const line of joins) {
      const parent = line.parent as Y.XmlElement | Y.XmlFragment | null;
      if (!parent) continue;
      const kids = parent.toArray();
      const idx = kids.indexOf(line);
      const above = idx > 0 ? kids[idx - 1] : null;
      if (!(above instanceof Y.XmlElement) || above.nodeName !== 'line') {
        line.setAttribute('revLine', null as unknown as string);
        continue;
      }
      const src = line.toArray().find((c): c is Y.XmlText => c instanceof Y.XmlText);
      let dst = above.toArray().find((c): c is Y.XmlText => c instanceof Y.XmlText);
      if (!dst) {
        dst = new Y.XmlText();
        above.insert(0, [dst]);
      }
      if (src) {
        let at = dst.length;
        for (const d of src.toDelta() as Delta) {
          if (typeof d.insert !== 'string') continue;
          dst.insert(at, d.insert, d.attributes || {});
          at += d.insert.length;
        }
      }
      parent.delete(idx, 1);
    }
  }, origin);
  return changes;
}

function attrKey(attrs: Record<string, unknown>, name: string): unknown {
  for (const [k, v] of Object.entries(attrs)) if (k === name || k.startsWith(name + '--')) return v;
  return undefined;
}

function nullify(attrs: Record<string, unknown>, names: string[]): Record<string, null> {
  const o: Record<string, null> = {};
  for (const k of Object.keys(attrs)) if (names.some((n) => k === n || k.startsWith(n + '--'))) o[k] = null;
  return o;
}

// Read live attributes without invoking methods supplied by collaborators.
const safeAttribute = (value: unknown): string => typeof value === 'string' ? value : '';
