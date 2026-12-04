import { Plugin, TextSelection, type EditorState, type Transaction } from 'prosemirror-state';
import type { Node as PMNode } from 'prosemirror-model';
import { Mapping, ReplaceAroundStep, ReplaceStep } from 'prosemirror-transform';
import { screenplaySchema as schema } from '@inkwell/shared/kernel';
import { formatRevType, parseRevType } from '@inkwell/shared/modules/revisions';
import { isRemote } from '../../kernel/editor/transactions.js';

// ---------------------------------------------------------------------------
// Revision tracking: inserted text gets the active draft's mark; deletions
// are kept as struck-through "del" text until accepted or rejected.

export interface TrackOpts {
  current: () => string | null;
}

function markInsertions(tr: Transaction, state: EditorState, draft: string): Transaction | null {
  const ranges: [number, number][] = [];
  tr.mapping.maps.forEach((map, i) => {
    map.forEach((_os, _oe, ns, ne) => {
      if (ne > ns) {
        // map through later steps
        let a = ns;
        let b = ne;
        for (let k = i + 1; k < tr.mapping.maps.length; k++) {
          a = tr.mapping.maps[k].map(a, 1);
          b = tr.mapping.maps[k].map(b, -1);
        }
        if (b > a) ranges.push([a, b]);
      }
    });
  });
  if (!ranges.length) return null;
  const out = state.tr;
  for (const [a, b] of ranges) {
    state.doc.nodesBetween(a, b, (n, pos) => {
      if (!n.isText) return true;
      const s = Math.max(a, pos);
      const e = Math.min(b, pos + n.nodeSize);
      if (e > s) {
        // anything newly inserted is this draft's new words, even inside struck text
        if (n.marks.some((m) => m.type === schema.marks.del)) out.removeMark(s, e, schema.marks.del);
        out.addMark(s, e, schema.marks.rev.create({ id: draft }));
      }
      return false;
    });
  }
  return out.docChanged ? out.setMeta('revMarked', true) : null;
}

/** Replace a deletion of [from, to) with "del" marks (own fresh insertions are really deleted). */
export function trackedDelete(state: EditorState, from: number, to: number, draft: string, tr: Transaction = state.tr): Transaction {
  const pieces: { from: number; to: number; own: boolean; del: boolean }[] = [];
  state.doc.nodesBetween(from, to, (n, pos) => {
    if (!n.isText) return true;
    const s = Math.max(from, pos);
    const e = Math.min(to, pos + n.nodeSize);
    if (e <= s) return false;
    const own = n.marks.some((m) => m.type === schema.marks.rev && m.attrs.id === draft);
    const del = n.marks.some((m) => m.type === schema.marks.del);
    pieces.push({ from: s, to: e, own, del });
    return false;
  });
  // structural deletion across lines: join lines normally but keep text struck
  for (let i = pieces.length - 1; i >= 0; i--) {
    const p = pieces[i];
    const a = tr.mapping.map(p.from);
    const b = tr.mapping.map(p.to);
    if (p.own) tr.delete(a, b);
    else if (!p.del) {
      // keep an earlier draft's mark: rejecting this deletion brings the text
      // back still tracked by that draft
      tr.addMark(a, b, schema.marks.del.create({ rev: draft }));
    }
  }
  return tr;
}

/**
 * Element-type history of a line across drafts: "blue:action|pink:character"
 * means Blue changed it from action, then Pink from character. Changing the
 * type back to what this draft started from removes the entry.
 */
function recordTypeChange(cur: unknown, draft: string, was: string, now: string): string | null {
  const es = parseRevType(cur);
  const mine = es.find((e) => e.draft === draft);
  if (mine) {
    if (mine.type === now && es[es.length - 1] === mine) return formatRevType(es.slice(0, -1));
    return formatRevType(es);
  }
  return formatRevType([...es, { draft, type: was }]);
}

/** Mark [from, to) of `tr.doc` deleted in `draft` (own new text really goes). */
function strike(tr: Transaction, from: number, to: number, draft: string) {
  const pieces: { from: number; to: number; own: boolean; del: boolean }[] = [];
  tr.doc.nodesBetween(from, to, (n, pos) => {
    if (!n.isText) return true;
    const a = Math.max(from, pos);
    const b = Math.min(to, pos + n.nodeSize);
    if (b > a) pieces.push({ from: a, to: b, own: n.marks.some((m) => m.type === schema.marks.rev && m.attrs.id === draft), del: n.marks.some((m) => m.type === schema.marks.del) });
    return false;
  });
  const start = tr.mapping.maps.length;
  for (let i = pieces.length - 1; i >= 0; i--) {
    const p = pieces[i];
    const m = tr.mapping.slice(start);
    const a = m.map(p.from);
    const b = m.map(p.to);
    if (p.own) tr.delete(a, b);
    else if (!p.del) tr.addMark(a, b, schema.marks.del.create({ rev: draft }));
  }
}

/** A line's text is only this draft's new words (or nothing). Struck original words are not new. */
const onlyNew = (n: PMNode, draft: string) => {
  let ok = true;
  n.forEach((t) => {
    if (t.isText && !t.marks.some((m) => m.type === schema.marks.rev && m.attrs.id === draft && !t.marks.some((x) => x.type === schema.marks.del))) ok = false;
  });
  return ok;
};
/** The line was split off or added in this draft, so joining it back only undoes that. */
const ownLine = (n: PMNode, draft: string) => n.attrs.revLine === `${draft}:added` || n.attrs.revLine === `${draft}:split`;

/**
 * While a revision draft is active, rewrite any local edit that would remove
 * original text (replace, cut, paste over a selection, deleting across lines)
 * so the text is struck through instead and new text goes after it. Lines are
 * joined only when that loses no original words; otherwise `onRefused` is called.
 */
export function trackTransaction(state: EditorState, tr: Transaction, draft: string, onRefused: () => void): Transaction | null {
  if (!tr.docChanged || isRemote(tr) || tr.getMeta('noTrack') || tr.getMeta('tracked') || tr.getMeta('revMarked') || tr.getMeta('addToHistory') === false) return null;
  // structural steps (wrapping/unwrapping) that would remove words can't be
  // tracked: refuse them. Element-type changes keep their content and pass.
  const losesAround = tr.steps.some((st, i) => {
    if (!(st instanceof ReplaceAroundStep)) return false;
    const j = st.toJSON() as { from: number; to: number; gapFrom: number; gapTo: number; insert: number; slice?: { content?: { type: string }[] } };
    const doc = tr.docs[i];
    // a plain attribute change (same node rewrapped around its own content) is fine
    const node = doc.nodeAt(j.from);
    const same = j.gapFrom === j.from + 1 && j.gapTo === j.to - 1 && j.insert === 1 && j.slice?.content?.length === 1 && node?.type.name === j.slice.content[0].type && node.nodeSize === j.to - j.from;
    return !same;
  });
  if (losesAround) {
    onRefused();
    return state.tr.setMeta('tracked', true);
  }
  if (!tr.steps.every((st) => st instanceof ReplaceStep)) return null;
  // only rewrite when something original would be lost
  let loses = false;
  tr.steps.forEach((st, i) => {
    const s = st as ReplaceStep;
    if (s.from >= s.to) return;
    const doc = tr.docs[i];
    if (!doc.resolve(s.from).sameParent(doc.resolve(s.to))) loses = true;
    // only this draft's own (unstruck) new words may really go; struck text is
    // still original until the draft is accepted
    doc.nodesBetween(s.from, s.to, (n) => {
      if (n.isText && (n.marks.some((m) => m.type === schema.marks.del) || !n.marks.some((m) => m.type === schema.marks.rev && m.attrs.id === draft))) loses = true;
      return !loses;
    });
  });
  if (!loses) return null;
  // an edit running into or out of a dual-dialogue / A/V block can't be shown
  // as a tracked change: refuse it (edit inside the block, or around it)
  const container = (doc: PMNode, p: number) => {
    const $p = doc.resolve(p);
    for (let d = $p.depth; d > 0; d--) if ($p.node(d).type === schema.nodes.column) return `${$p.before(d)}`;
    return 'top';
  };
  const crosses = tr.steps.some((st, i) => {
    const s = st as ReplaceStep;
    if (s.from >= s.to) return false;
    const doc = tr.docs[i];
    if (container(doc, s.from) !== container(doc, s.to)) return true;
    let block = false;
    doc.nodesBetween(s.from, s.to, (n, pos) => {
      if (n.type === schema.nodes.columns && (pos < s.from || pos + n.nodeSize > s.to || container(doc, s.from) === 'top')) block = true;
      return !block && n.type !== schema.nodes.line;
    });
    return block;
  });
  if (crosses) {
    onRefused();
    return state.tr.setMeta('tracked', true);
  }
  const out = state.tr;
  let refused = false;
  tr.steps.forEach((st, i) => {
    const s = st as ReplaceStep;
    // (built from a copy: Mapping.slice(...).invert() would invert every step)
    const back = new Mapping(tr.mapping.maps.slice(0, i)).invert();
    const toOut = (p: number, assoc: number) => out.mapping.map(back.map(p, assoc), assoc);
    let a = toOut(s.from, 1);
    let b = toOut(s.to, -1);
    if (b < a) b = a;
    if (b > a) {
      const $a = out.doc.resolve(a);
      const $b = out.doc.resolve(b);
      if ($a.sameParent($b)) strike(out, a, b, draft);
      else {
        // across lines: strike the text, keep the lines. A join is allowed only
        // where a line involved has no original words.
        const lines: { pos: number; node: PMNode }[] = [];
        out.doc.nodesBetween(a, b, (n, pos) => {
          if (n.type === schema.nodes.line) {
            lines.push({ pos, node: n });
            return false;
          }
          return true;
        });
        const textInside = (() => {
          let t = false;
          out.doc.nodesBetween(a, b, (n, pos) => {
            if (n.isText && Math.min(b, pos + n.nodeSize) > Math.max(a, pos)) t = true;
            return !t;
          });
          return t;
        })();
        // an empty line above: remove the empty line, so the line below keeps
        // its element type, identity and revision markers
        if (!textInside && lines.length === 2 && !lines[0].node.content.size) out.delete(lines[0].pos, lines[0].pos + lines[0].node.nodeSize);
        // joining back a line this draft split off or added only undoes that
        else if (!textInside && lines.length === 2 && (ownLine(lines[1].node, draft) || onlyNew(lines[1].node, draft))) out.delete(a, b);
        else if (!textInside) refused = true;
        else strike(out, a, b, draft);
      }
    }
    if (s.slice.size) {
      // new content goes after anything struck
      const at = out.mapping.map(back.map(s.to, 1), 1);
      out.replace(at, at, s.slice);
    }
    void a;
  });
  if (refused && !out.docChanged) {
    onRefused();
    return state.tr.setMeta('tracked', true);
  }
  // keep the caret where the edit left it
  try {
    const head = out.mapping.map(tr.mapping.invert().map(tr.selection.head, 1), 1);
    out.setSelection(TextSelection.near(out.doc.resolve(Math.min(head, out.doc.content.size))));
  } catch {
    /* default mapped selection */
  }
  for (const k of ['uiEvent', 'paste']) if (tr.getMeta(k) != null) out.setMeta(k, tr.getMeta(k));
  if (tr.scrolledIntoView) out.scrollIntoView();
  return out.setMeta('tracked', true);
}

export function trackingPlugin(opts: TrackOpts) {
  return new Plugin({
    props: {
      handleKeyDown(view, e) {
        const draft = opts.current();
        if (!draft) return false;
        if (e.key !== 'Backspace' && e.key !== 'Delete') return false;
        const { state } = view;
        const { from, to, empty, $from } = state.selection;
        if (empty) {
          // at line boundaries fall back to joining lines
          if (e.key === 'Backspace' && $from.parentOffset === 0) return false;
          if (e.key === 'Delete' && $from.parentOffset === $from.parent.content.size) return false;
          const a = e.key === 'Backspace' ? from - 1 : from;
          const b = e.key === 'Backspace' ? from : from + 1;
          const tr = trackedDelete(state, a, b, draft);
          tr.setSelection(TextSelection.create(tr.doc, e.key === 'Backspace' ? tr.mapping.map(a, -1) : tr.mapping.map(b)));
          view.dispatch(tr.setMeta('tracked', true));
          return true;
        }
        if ($from.sameParent(state.selection.$to)) {
          const tr = trackedDelete(state, from, to, draft);
          tr.setSelection(TextSelection.create(tr.doc, tr.mapping.map(from)));
          view.dispatch(tr.setMeta('tracked', true));
          return true;
        }
        return false;
      },
      handleTextInput(view, from, to, text) {
        const draft = opts.current();
        if (!draft || from === to) return false;
        const { state } = view;
        if (!state.doc.resolve(from).sameParent(state.doc.resolve(to))) return false;
        const tr = trackedDelete(state, from, to, draft);
        const at = tr.mapping.map(to);
        tr.insert(at, schema.text(text, [schema.marks.rev.create({ id: draft })]));
        tr.setSelection(TextSelection.create(tr.doc, at + text.length));
        view.dispatch(tr.setMeta('tracked', true));
        return true;
      },
    },
    appendTransaction(trs, _old, state) {
      const draft = opts.current();
      if (!draft) return null;
      const user = trs.filter((t) => t.docChanged && !isRemote(t) && !t.getMeta('revMarked') && !t.getMeta('noTrack'));
      if (!user.length) return null;
      // re-create a combined transaction to compute inserted ranges
      let out: Transaction | null = null;
      for (const t of user) {
        const r = markInsertions(t, state, draft);
        if (r) out = r;
      }
      // lines that didn't exist before: added (no original words) or split off;
      // existing lines whose element type changed remember the type they had
      const before = new Map<string, string>();
      const ambiguous = new Set<string>();
      _old.doc.descendants((n) => {
        if (n.type === schema.nodes.line) {
          if (n.attrs.id && before.has(n.attrs.id)) ambiguous.add(n.attrs.id);
          else if (n.attrs.id) before.set(n.attrs.id, n.attrs.type);
          return false;
        }
        return true;
      });
      const tr = out || state.tr;
      // words that are not this draft's own new words (struck words are still original)
      const hasOriginal = (n: PMNode) => {
        let o = false;
        n.forEach((t) => {
          if (t.isText && (t.marks.some((m) => m.type === schema.marks.del) || !t.marks.some((m) => m.type === schema.marks.rev && m.attrs.id === draft))) o = true;
        });
        return o;
      };
      const all: { pos: number; node: PMNode }[] = [];
      tr.doc.descendants((n, pos) => {
        if (n.type !== schema.nodes.line) return true;
        all.push({ pos, node: n });
        return false;
      });
      // a split leaves two lines with the same id: the one holding the original
      // words is the existing line, the other is new
      const groups = new Map<string, number[]>();
      all.forEach((l, i) => {
        const id = l.node.attrs.id || `#${i}`;
        (groups.get(id) || groups.set(id, []).get(id)!).push(i);
      });
      const isNew = new Set<number>();
      for (const [id, idx] of groups) {
        if (!before.has(id)) {
          idx.forEach((i) => isNew.add(i));
          continue;
        }
        const keep = idx.find((i) => hasOriginal(all[i].node)) ?? idx[0];
        idx.forEach((i) => i !== keep && isNew.add(i));
      }
      all.forEach(({ pos, node: n }, i) => {
        if (isNew.has(i)) {
          const marker = `${draft}:${hasOriginal(n) ? 'split' : 'added'}`;
          if (n.attrs.revLine !== marker || n.attrs.revType) tr.setNodeMarkup(pos, undefined, { ...n.attrs, revLine: marker, revType: null });
          return;
        }
        // a line's marker follows its words: an added line that now holds original
        // words (joined into it) must rejoin on Reject; a split line left with
        // only new words is just added
        const attrs = { ...n.attrs };
        const [md, kind] = String(n.attrs.revLine || '').split(':');
        if (md === draft && (kind === 'added' || kind === 'split')) attrs.revLine = `${draft}:${hasOriginal(n) ? 'split' : 'added'}`;
        const was = ambiguous.has(n.attrs.id) ? undefined : before.get(n.attrs.id);
        if (was && was !== n.attrs.type) attrs.revType = recordTypeChange(n.attrs.revType, draft, was, n.attrs.type);
        if (attrs.revLine !== n.attrs.revLine || attrs.revType !== n.attrs.revType) tr.setNodeMarkup(pos, undefined, attrs);
      });
      return tr.docChanged ? tr.setMeta('revMarked', true) : null;
    },
  });
}
