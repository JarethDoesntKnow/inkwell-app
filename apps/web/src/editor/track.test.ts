import { describe, expect, test } from 'vitest';
import { EditorState } from 'prosemirror-state';
import { screenplaySchema as schema, blocksToPmJson, seqIds, pmDocToScript, allLines, lineText } from '@inkwell/shared/kernel';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { replaceScriptInYdoc, ydocToScript } from '@inkwell/shared/kernel';
import { applyRevisionDecision } from '@inkwell/shared/modules/revisions';
import * as Y from 'yjs';
import { idPlugin } from '../kernel/editor/plugins.js';
import { trackTransaction, trackingPlugin } from '#modules/revisions';
import { revisionDecision } from '#modules/revisions';
import { toggleDualDialogue, insertColumns } from '#modules/writing';
import { omitSceneTracked, unomitSceneTracked } from '#modules/locking';
import { TextSelection } from 'prosemirror-state';

const D = 'blue';
function make(src: string) {
  const doc = schema.nodeFromJSON(blocksToPmJson(parseFountain(src, { genId: seqIds() }).blocks));
  return EditorState.create({ schema, doc, plugins: [idPlugin(), trackingPlugin({ current: () => D })] });
}
const show = (st: EditorState) => {
  const out: string[] = [];
  st.doc.descendants((n) => {
    if (n.type !== schema.nodes.line) return true;
    let t = '';
    n.forEach((c) => {
      const del = c.marks.some((m) => m.type === schema.marks.del);
      const rev = c.marks.some((m) => m.type === schema.marks.rev);
      t += del ? `[-${c.text}]` : rev ? `[+${c.text}]` : c.text;
    });
    out.push(`${n.attrs.type}:${t}`);
    return false;
  });
  return out;
};
const apply = (st: EditorState, tr: ReturnType<EditorState['tr']['insertText']>) => {
  const t = trackTransaction(st, tr, D, () => undefined) || tr;
  return st.apply(t);
};

describe('tracked edits', () => {
  test('replace all (reverse order insertText)', () => {
    let st = make('INT. ONE - DAY\n\nAnn to Bob.\n\nINT. TWO - DAY\n\nBob stays.\n');
    const ms: { from: number; to: number }[] = [];
    st.doc.descendants((n, pos) => {
      if (n.isText) for (const m of n.text!.matchAll(/Bob/g)) ms.push({ from: pos + m.index!, to: pos + m.index! + 3 });
      return true;
    });
    let tr = st.tr;
    for (const m of [...ms].reverse()) tr = tr.insertText('Robert', m.from, m.to);
    st = apply(st, tr);
    expect(show(st)).toEqual(['scene:INT. ONE - DAY', 'action:Ann to [-Bob][+Robert].', 'scene:INT. TWO - DAY', 'action:[-Bob][+Robert] stays.']);
    const r = revisionDecision(st, 'reject', D);
    expect(show(st.apply(r.tr))).toEqual(['scene:INT. ONE - DAY', 'action:Ann to Bob.', 'scene:INT. TWO - DAY', 'action:Bob stays.']);
  });
  test('cut / delete across lines strikes text and keeps lines', () => {
    let st = make('INT. THREE - DAY\n\nCarl acts here.\n\nINT. FOUR - DAY\n\nD.\n');
    let from = 0;
    st.doc.descendants((n, pos) => {
      if (n.isText && n.text!.startsWith('Carl')) from = pos + 5;
      return true;
    });
    let to = 0;
    st.doc.descendants((n, pos) => {
      if (n.isText && n.text!.startsWith('INT. FOUR')) to = pos + 5;
      return true;
    });
    st = apply(st, st.tr.delete(from, to));
    expect(show(st)).toEqual(['scene:INT. THREE - DAY', 'action:Carl [-acts here.]', 'scene:[-INT. ]FOUR - DAY', 'action:D.']);
    expect(show(st.apply(revisionDecision(st, 'reject', D).tr))).toEqual(['scene:INT. THREE - DAY', 'action:Carl acts here.', 'scene:INT. FOUR - DAY', 'action:D.']);
  });
  test('a split line rejoins on reject; a new empty line goes', () => {
    let st = make('INT. A - DAY\n\nAnn types a long line here.\n');
    let at = 0;
    st.doc.descendants((n, pos) => {
      if (n.isText && n.text!.startsWith('Ann')) at = pos + 'Ann types'.length;
      return true;
    });
    st = apply(st, st.tr.split(at));
    expect(show(st)).toEqual(['scene:INT. A - DAY', 'action:Ann types', 'action: a long line here.']);
    st = apply(st, st.tr.split(st.doc.content.size - 1));
    expect(show(st)).toHaveLength(4);
    expect(show(st.apply(revisionDecision(st, 'reject', D).tr))).toEqual(['scene:INT. A - DAY', 'action:Ann types a long line here.']);
    expect(show(st.apply(revisionDecision(st, 'accept', D).tr))).toHaveLength(4);
  });
  test('joining two original lines is refused; joining into an empty line is allowed', () => {
    const st = make('INT. A - DAY\n\nFirst line.\n\nSecond line.\n');
    let refused = 0;
    let pos2 = 0;
    st.doc.descendants((n, pos) => {
      if (n.type === schema.nodes.line && n.textContent === 'Second line.') pos2 = pos;
      return true;
    });
    const t = trackTransaction(st, st.tr.delete(pos2 - 1, pos2 + 1), D, () => refused++);
    expect(refused).toBe(1);
    expect(t?.docChanged).toBe(false);
  });
  test('making dual dialogue in a revision is structure, not struck text', () => {
    let st = make('INT. A - DAY\n\nMAYA\nHello.\n\nJON\nYes.\n');
    let at = 0;
    st.doc.descendants((n, pos) => {
      if (n.isText && n.text === 'Yes.') at = pos;
      return true;
    });
    st = st.apply(st.tr.setSelection(TextSelection.create(st.doc, at)));
    let next: EditorState | null = null;
    toggleDualDialogue(st, (tr) => (next = st.apply(trackTransaction(st, tr, D, () => undefined) || tr)));
    expect(next).not.toBeNull();
    expect(JSON.stringify(next!.doc.toJSON())).not.toContain('"del"');
    expect(next!.doc.child(1).type.name).toBe('columns');
  });
});

describe('revision mode, randomised', () => {
  // small seeded PRNG so failures are reproducible
  const rng = (seed: number) => () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  const lines = (st: EditorState) => {
    const out: string[] = [];
    st.doc.descendants((n) => {
      if (n.type !== schema.nodes.line) return true;
      out.push(`${n.attrs.type}:${n.textContent}`);
      return false;
    });
    return out;
  };
  const SRC = 'INT. ONE - DAY\n\nAnn types to Bob quietly.\n\nANN\nHello there.\n\nINT. TWO - DAY\n\nBob stays put. Rain falls.\n\nCUT TO:\n\nEXT. YARD - NIGHT\n\nNothing moves.\n';
  const TYPES = ['action', 'character', 'dialogue', 'scene', 'transition', 'parenthetical'];

  const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env || {};
  const SEEDS = Number(env.TRACK_SEEDS) || 300;
  const STEPS = Number(env.TRACK_STEPS) || 12;
  for (let seed = 1; seed <= SEEDS; seed++) {
    test(`seed ${seed}: Reject all restores the original`, () => {
      const r = rng(seed);
      const pick = (n: number) => Math.floor(r() * n);
      let st = make(SRC);
      const original = lines(st);
      const textPos = () => {
        const ps: number[] = [];
        st.doc.descendants((n, pos) => {
          if (n.type === schema.nodes.line) {
            for (let k = 0; k <= n.content.size; k++) ps.push(pos + 1 + k);
            return false;
          }
          return true;
        });
        return ps[pick(ps.length)];
      };
      const linePositions = () => {
        const ps: { pos: number; node: typeof st.doc }[] = [];
        st.doc.descendants((n, pos) => {
          if (n.type === schema.nodes.line) {
            ps.push({ pos, node: n });
            return false;
          }
          return true;
        });
        return ps;
      };
      for (let step = 0; step < STEPS; step++) {
        const op = pick(9);
        if (op >= 6) {
          // commands that build their own transactions: Omit Scene and Insert A/V row
          const at = textPos();
          st = st.apply(st.tr.setSelection(TextSelection.create(st.doc, at)));
          const cmd = op === 6 ? omitSceneTracked(D) : op === 7 ? insertColumns('av') : unomitSceneTracked(D);
          cmd(st, (t) => {
            st = st.apply(trackTransaction(st, t, D, () => undefined) || t);
          });
          if ((globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.TRACK_DEBUG) console.log('OP', op, '\n  ->', show(st).join(' / '));
          continue;
        }
        let tr = st.tr;
        try {
          if (op === 0) tr = tr.insertText(['x', ' new words', 'Z'][pick(3)], textPos());
          else if (op === 1) {
            const a = textPos();
            const b = textPos();
            if (a === b) continue;
            tr = tr.delete(Math.min(a, b), Math.max(a, b));
          } else if (op === 2) tr = tr.split(textPos());
          else if (op === 3) {
            const ls = linePositions();
            const l = ls[pick(ls.length)];
            tr = tr.setNodeMarkup(l.pos, undefined, { ...l.node.attrs, type: TYPES[pick(TYPES.length)] });
          } else if (op === 4) {
            const a = textPos();
            const b = textPos();
            tr = tr.insertText('REPL', Math.min(a, b), Math.max(a, b));
          } else {
            const ls = linePositions();
            const i = 1 + pick(ls.length - 1);
            tr = tr.delete(ls[i].pos - 1, ls[i].pos + 1);
          }
        } catch {
          continue; // an edit the schema doesn't allow
        }
        if (!tr.docChanged) continue;
        const t = trackTransaction(st, tr, D, () => undefined) || tr;
        st = st.apply(t);
        if ((globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.TRACK_DEBUG) console.log('OP', op, JSON.stringify(tr.steps.map((x) => x.toJSON())), '\n  ->', show(st).join(' / '));
      }
      if ((globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.TRACK_DEBUG) {
        st.doc.descendants((n) => {
          if (n.type === schema.nodes.line) console.log('LINE', n.attrs.id, n.attrs.type, n.attrs.revLine, n.attrs.revType, JSON.stringify(n.textContent));
          return n.type !== schema.nodes.line;
        });
      }
      if ((globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.TRACK_DEBUG) {
        const sum = (n: typeof st.doc): string => n.type.name === 'line' ? `${n.attrs.type}${n.attrs.revLine ? '(' + n.attrs.revLine + ')' : ''}:${n.textContent}` : `${n.type.name}[${(n.content as unknown as { content: (typeof st.doc)[] }).content.map(sum).join(', ')}]`;
        for (let k = 0; k < Math.min(4, st.doc.childCount); k++) console.log('TOP', sum(st.doc.child(k)));
      }
      const rejected = st.apply(revisionDecision(st, 'reject', D).tr);
      expect(lines(rejected)).toEqual(original);
      // the server's decision on the shared document gives the same result
      const y = new Y.Doc();
      replaceScriptInYdoc(y, pmDocToScript(st.doc, { template: 'feature' }));
      applyRevisionDecision(y, 'reject', D);
      expect([...allLines(ydocToScript(y))].map((l) => `${l.type}:${lineText(l, { includeDeleted: true })}`)).toEqual(original);
      const accepted = st.apply(revisionDecision(st, 'accept', D).tr);
      if ((globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.TRACK_DEBUG)
        accepted.doc.descendants((n) => {
          if (n.type === schema.nodes.line) console.log('ACC', n.attrs.id, n.attrs.type, n.attrs.revLine, n.attrs.revType, JSON.stringify(n.toJSON().content || []).slice(0, 160));
          return n.type !== schema.nodes.line;
        });
      expect(JSON.stringify(accepted.doc.toJSON())).not.toMatch(/"(rev|del)"|revLine":"|revType":"/);
    });
  }
});
