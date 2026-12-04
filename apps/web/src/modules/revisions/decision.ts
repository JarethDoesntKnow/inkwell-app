import type { EditorState, Transaction } from 'prosemirror-state';
import type { Node as PMNode } from 'prosemirror-model';
import { screenplaySchema as schema } from '@inkwell/shared/kernel';
import { decideRevType } from '@inkwell/shared/modules/revisions';

/**
 * Accept or reject tracked revisions as one editor transaction, so it is a
 * normal undo step. Accept: inserted text keeps its words and loses the mark;
 * struck-through text goes. Reject: inserted text goes; struck-through text
 * comes back. Returns the transaction and how many changes it decided.
 */
export function revisionDecision(state: EditorState, mode: 'accept' | 'reject', draftId?: string): { tr: Transaction; changes: number } {
  const hit = (id: unknown) => id != null && (!draftId || id === draftId);
  // per text run: the "added in" mark and the "struck in" mark are decided separately
  const decide = (n: PMNode) => {
    const rev = n.marks.find((m) => m.type === schema.marks.rev);
    const del = n.marks.find((m) => m.type === schema.marks.del);
    const r = !!rev && hit(rev.attrs.id);
    const d = !!del && hit(del.attrs.rev);
    if (!r && !d) return null;
    const drop = (d && mode === 'accept') || (r && mode === 'reject');
    return { drop, unRev: !drop && r && mode === 'accept', unDel: !drop && d && mode === 'reject' };
  };
  type Op = { from: number; to: number; drop: boolean; unRev: boolean; unDel: boolean };
  const ops: Op[] = [];
  const removeLines: { from: number; to: number; ops: Op[] }[] = [];
  const joins: number[] = []; // positions of line starts to join to the line above
  const clear: number[] = []; // line positions whose revLine marker goes
  const retype: { pos: number; type: string; history: string | null }[] = [];
  const unomit: number[] = []; // headings omitted in a rejected draft
  const reomit: number[] = []; // headings restored in a rejected draft
  let changes = 0;
  let lineCount = 0;
  state.doc.descendants((line, lpos, parent, index) => {
    if (line.type === schema.nodes.columns && mode === 'reject') {
      // a dual-dialogue / A/V / multi-column block added in the rejected draft goes as a whole
      let added = true;
      line.descendants((l) => {
        if (l.type !== schema.nodes.line) return true;
        const [d, k] = String(l.attrs.revLine || '').split(':');
        if (!(k === 'added' && hit(d))) added = false;
        l.forEach((t) => {
          if (t.isText && (t.marks.some((m) => m.type === schema.marks.del) || !t.marks.some((m) => m.type === schema.marks.rev && hit(m.attrs.id)))) added = false;
        });
        return false;
      });
      if (added) {
        changes++;
        removeLines.push({ from: lpos, to: lpos + line.nodeSize, ops: [] });
        return false;
      }
      return true;
    }
    if (line.type !== schema.nodes.line) return true;
    lineCount++;
    let any = false;
    let keeps = false;
    const mine: Op[] = [];
    line.forEach((t, off) => {
      const d = t.isText ? decide(t) : null;
      if (!d) {
        if (t.isText && t.text) keeps = true;
        return;
      }
      any = true;
      changes++;
      if (!d.drop) keeps = true;
      const from = lpos + 1 + off;
      mine.push({ from, to: from + t.nodeSize, ...d });
    });
    const rt = decideRevType(line.attrs.type, line.attrs.revType, mode, draftId);
    if (rt.changes) {
      changes += rt.changes;
      retype.push({ pos: lpos, type: rt.type, history: rt.history });
    }
    const [lineDraft, kind] = String(line.attrs.revLine || '').split(':');
    const lineHit = !!line.attrs.revLine && hit(lineDraft);
    if (lineHit) changes++;
    const soleInColumn = parent?.type === schema.nodes.column && parent.childCount === 1;
    const [omitDraft, omitKind] = String(line.attrs.revOmit || '').split(':');
    if (line.attrs.revOmit && hit(omitDraft)) {
      changes++;
      if (omitKind === 'restored') {
        // a restored heading: Reject omits it again
        if (mode === 'reject') reomit.push(lpos);
        else unomit.push(lpos);
      } else {
        unomit.push(lpos);
        // an accepted omission ends like a plain Omit Scene: the heading keeps only OMITTED
        if (mode === 'accept' && line.content.size) ops.push({ from: lpos + 1, to: lpos + 1 + line.content.size, drop: true, unRev: false, unDel: false });
      }
    }
    // (whether there is a line to join to is checked when applying, after removals)
    if (lineHit && mode === 'reject' && kind === 'split' && index > 0) {
      // a line split off in the rejected draft joins the one above again
      ops.push(...mine);
      joins.push(lpos);
    } else if (((any && !keeps) || (lineHit && !keeps && ((mode === 'reject' && kind === 'added') || (mode === 'accept' && kind === 'deleted')))) && !soleInColumn) {
      // a line whose words all go (or added and left empty) goes as a whole
      removeLines.push({ from: lpos, to: lpos + line.nodeSize, ops: mine });
    } else {
      ops.push(...mine);
      if (lineHit) clear.push(lpos);
    }
    return false;
  });
  // the script keeps at least one line: that one is emptied instead of removed
  const topRemoved = removeLines.filter((r) => state.doc.resolve(r.from).depth === 0);
  if (topRemoved.length && topRemoved.length >= state.doc.childCount) {
    // every top-level line/block would go: keep the first top-level line, emptied
    const keep = topRemoved.find((r) => state.doc.nodeAt(r.from)?.type === schema.nodes.line) ?? topRemoved[0];
    removeLines.splice(removeLines.indexOf(keep), 1);
    ops.push(...keep.ops);
  }
  const tr = state.tr;
  // marks and attributes first (positions unchanged), then deletions from the end
  for (const o of ops) {
    if (o.unRev) tr.removeMark(o.from, o.to, schema.marks.rev);
    if (o.unDel) tr.removeMark(o.from, o.to, schema.marks.del);
  }
  for (const p of clear) tr.setNodeAttribute(p, 'revLine', null);
  for (const p of unomit) {
    if (mode === 'reject') tr.setNodeAttribute(p, 'omitted', false);
    tr.setNodeAttribute(p, 'revOmit', null);
  }
  for (const p of reomit) {
    tr.setNodeAttribute(p, 'omitted', true);
    tr.setNodeAttribute(p, 'revOmit', null);
  }
  for (const r of retype) {
    tr.setNodeAttribute(r.pos, 'type', r.type);
    tr.setNodeAttribute(r.pos, 'revType', r.history);
  }
  // structure top-down through the mapping: a removed line goes first, so a
  // split line below it joins whatever line is above it by then
  const cuts = [
    ...ops.filter((o) => o.drop).map((o) => ({ kind: 'text' as const, from: o.from, to: o.to })),
    ...removeLines.map((r) => ({ kind: 'line' as const, ...r })),
    ...joins.map((p) => ({ kind: 'join' as const, from: p, to: p })),
  ].sort((a, b) => a.from - b.from || (a.kind === 'join' ? 1 : -1));
  for (const c of cuts) {
    if (c.kind === 'join') {
      const p = tr.mapping.map(c.from, 1);
      const $p = tr.doc.resolve(p);
      const above = $p.nodeBefore;
      if (above && above.type === schema.nodes.line) tr.delete(p - 1, p + 1);
      else {
        // nothing to join to (first line of its column or of the script): just drop the marker
        const n = tr.doc.nodeAt(p);
        if (n?.type === schema.nodes.line) tr.setNodeAttribute(p, 'revLine', null);
      }
    } else {
      const a = tr.mapping.map(c.from, 1);
      const b = tr.mapping.map(c.to, -1);
      if (b > a) tr.delete(a, b);
    }
  }
  tr.setMeta('noTrack', true).setMeta('allowLocked', true);
  return { tr, changes };
}
