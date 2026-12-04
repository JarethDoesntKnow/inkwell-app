import type { Command } from 'prosemirror-state';
import { screenplaySchema as schema } from '@inkwell/shared/kernel';
import { currentLine, sceneRange, topPos } from '../../kernel/editor/lines.js';

/**
 * Omit in a revision draft: the scene's words are struck (its empty lines are
 * marked deleted) and the heading becomes OMITTED with an "omitted in <draft>"
 * marker, so Reject brings the whole scene back and Accept makes it final.
 */
export function omitSceneTracked(draft: string): Command {
  return (state, dispatch) => {
    const i = state.selection.$from.index(0);
    const [s, e] = sceneRange(state.doc, i);
    const head = state.doc.child(s);
    if (head.attrs.type !== 'scene' || head.attrs.omitted) return false;
    if (!dispatch) return true;
    const tr = state.tr;
    const from = topPos(state.doc, s);
    const to = topPos(state.doc, e);
    const texts: { from: number; to: number; own: boolean }[] = [];
    const empties: number[] = [];
    state.doc.nodesBetween(from + head.nodeSize, to, (n, pos) => {
      if (n.type === schema.nodes.line) {
        // empty lines go when the omission is accepted, except lines this draft
        // added (those are removed by Reject anyway)
        if (!n.content.size && n.attrs.revLine !== `${draft}:added`) empties.push(pos);
        n.forEach((t, off) => {
          if (!t.isText || t.marks.some((m) => m.type === schema.marks.del)) return;
          texts.push({ from: pos + 1 + off, to: pos + 1 + off + t.nodeSize, own: t.marks.some((m) => m.type === schema.marks.rev && m.attrs.id === draft) });
        });
        return false;
      }
      return true;
    });
    for (const p of empties) tr.setNodeAttribute(p, 'revLine', `${draft}:deleted`);
    for (const t of texts) if (!t.own) tr.addMark(t.from, t.to, schema.marks.del.create({ rev: draft }));
    for (const t of texts.filter((x) => x.own).reverse()) tr.delete(t.from, t.to);
    tr.setNodeMarkup(from, undefined, { ...head.attrs, omitted: true, revOmit: draft });
    dispatch(tr.setMeta('tracked', true));
    return true;
  };
}

/** Omit the scene at the cursor: clears its content and leaves an OMITTED placeholder (keeps the number). */
export const omitScene: Command = (state, dispatch) => {
  const $p = state.selection.$from;
  const i = $p.index(0);
  const doc = state.doc;
  const [s, e] = sceneRange(doc, i);
  const head = doc.child(s);
  if (head.attrs.type !== 'scene') return false;
  if (dispatch) {
    const from = topPos(doc, s);
    const to = topPos(doc, e);
    const tr = state.tr.replaceWith(from, to, schema.nodes.line.create({ ...head.attrs, omitted: true }));
    // a production action (the scene keeps its number as OMITTED), not a tracked deletion
    dispatch(tr.setMeta('noTrack', true));
  }
  return true;
};

/**
 * Restore an omitted heading in a revision draft: recorded as "<draft>:restored"
 * so Reject puts it back to OMITTED. Restoring a scene omitted in this same draft
 * simply undoes that omission.
 */
export function unomitSceneTracked(draft: string): Command {
  return (state, dispatch) => {
    const l = currentLine(state);
    if (!l || !l.node.attrs.omitted) return false;
    const mine = l.node.attrs.revOmit === draft;
    if (dispatch) dispatch(state.tr.setNodeMarkup(l.pos, undefined, { ...l.node.attrs, omitted: false, revOmit: mine ? null : `${draft}:restored` }).setMeta('tracked', true));
    return true;
  };
}

export const unomitScene: Command = (state, dispatch) => {
  const l = currentLine(state);
  if (!l || !l.node.attrs.omitted) return false;
  if (dispatch) dispatch(state.tr.setNodeMarkup(l.pos, undefined, { ...l.node.attrs, omitted: false }));
  return true;
};

/** Lock or unlock the line at the cursor (or the whole scene if `scene`). */
export function toggleLock(userId: string, scene = false, mayRelease: (holder: string) => boolean = () => false): Command {
  return (state, dispatch) => {
    const l = currentLine(state);
    if (!l) return false;
    const locking = !l.node.attrs.lockedBy;
    if (!locking && l.node.attrs.lockedBy !== userId && !mayRelease(l.node.attrs.lockedBy)) return false;
    if (dispatch) {
      const tr = state.tr;
      if (scene) {
        const i = state.selection.$from.index(0);
        const [s, e] = sceneRange(state.doc, i);
        let p = topPos(state.doc, s);
        for (let k = s; k < e; k++) {
          const n = state.doc.child(k);
          if (n.type === schema.nodes.line) tr.setNodeMarkup(p, undefined, { ...n.attrs, lockedBy: locking ? userId : null });
          else
            n.descendants((d, pos) => {
              if (d.type === schema.nodes.line) tr.setNodeMarkup(p + 1 + pos, undefined, { ...d.attrs, lockedBy: locking ? userId : null });
            });
          p += n.nodeSize;
        }
      } else tr.setNodeMarkup(l.pos, undefined, { ...l.node.attrs, lockedBy: locking ? userId : null });
      tr.setMeta('allowLocked', true);
      dispatch(tr);
    }
    return true;
  };
}
