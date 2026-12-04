import { Plugin } from 'prosemirror-state';
import type { Node as PMNode } from 'prosemirror-model';
import { AddMarkStep, RemoveMarkStep } from 'prosemirror-transform';
import { type Line, type ScriptMeta, screenplaySchema as schema } from '@inkwell/shared/kernel';
import { computeSceneNumbers } from '@inkwell/shared/modules/pagination';
import { isRemote } from '../../kernel/editor/transactions.js';
import { lockedByOther } from './policy.js';

// ---------------------------------------------------------------------------
// Locked scene numbers: a scene added while numbers are locked keeps the number
// it is first given (e.g. 12A), so later inserts can't renumber it.

export function sceneNumberPlugin(getMeta: () => ScriptMeta) {
  return new Plugin({
    appendTransaction(trs, _old, state) {
      if (!getMeta().sceneNumbers?.locked || !trs.some((t) => t.docChanged && !isRemote(t))) return null;
      const heads: { pos: number; node: PMNode }[] = [];
      state.doc.descendants((n, pos) => {
        if (n.type === schema.nodes.line) {
          if (n.attrs.type === 'scene') heads.push({ pos, node: n });
          return false;
        }
        return true;
      });
      if (!heads.some((h) => !h.node.attrs.sceneNumber)) return null;
      const nums = computeSceneNumbers(heads.map((h) => ({ kind: 'line', id: h.node.attrs.id, type: 'scene', runs: [], sceneNumber: h.node.attrs.sceneNumber || undefined }) as Line), true);
      const tr = state.tr;
      for (const h of heads) if (!h.node.attrs.sceneNumber && nums.get(h.node.attrs.id)) tr.setNodeMarkup(h.pos, undefined, { ...h.node.attrs, sceneNumber: nums.get(h.node.attrs.id) });
      // part of the user's edit: it must stay in the same undo step (an appended
      // transaction marked addToHistory=false would drop the whole edit from undo)
      return tr.setMeta('allowLocked', true).setMeta('noTrack', true);
    },
  });
}

// ---------------------------------------------------------------------------
// Locked lines: block edits to lines locked by someone else

export function lockPlugin(me: () => string, onBlocked: () => void) {
  return new Plugin({
    filterTransaction(tr, state) {
      if (!tr.docChanged || isRemote(tr) || tr.getMeta('allowLocked')) return true;
      let blocked = false;
      tr.mapping.maps.forEach((map, i) => {
        if (blocked) return;
        const doc = i === 0 ? state.doc : tr.docs[i];
        map.forEach((os, oe) => {
          if (blocked) return;
          doc.nodesBetween(Math.max(0, os - 1), Math.min(doc.content.size, oe + 1), (n) => {
            if (n.type === schema.nodes.line && lockedByOther(n.attrs.lockedBy, me())) blocked = true;
            return !blocked;
          });
        });
      });
      // mark changes (tags, bold…) move no text, so the maps above miss them: check their ranges
      tr.steps.forEach((step, i) => {
        if (blocked || !(step instanceof AddMarkStep || step instanceof RemoveMarkStep)) return;
        const doc = tr.docs[i];
        doc.nodesBetween(Math.max(0, step.from), Math.min(doc.content.size, step.to), (n) => {
          if (n.type === schema.nodes.line && lockedByOther(n.attrs.lockedBy, me())) blocked = true;
          return !blocked;
        });
      });
      if (blocked) setTimeout(onBlocked, 0);
      return !blocked;
    },
  });
}
