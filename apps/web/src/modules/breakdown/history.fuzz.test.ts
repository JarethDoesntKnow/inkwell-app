/** B20: undoing every breakdown edit brings back exactly what was there, notes included. */
import { describe, expect, test } from 'vitest';
import * as Y from 'yjs';
import fc from 'fast-check';
import { addManualItem, moveSceneRecord, patchElement, readElementRecords, readSceneRecords, removeManualItem, removeSceneRecord, setSceneNotes, setSceneSnapshot } from '@inkwell/shared/modules/breakdown';
import { breakdownEdit, breakdownHistory } from './history.js';

const RUNS = Number((globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.FUZZ_RUNS || 150);
const scene = fc.constantFrom('s1', 's2', 's3');
const word = fc.stringMatching(/^[A-Za-z]{1,6}$/);
const op = fc.oneof(
  fc.record({ t: fc.constant('add' as const), scene, name: word }),
  fc.record({ t: fc.constant('remove' as const), scene, name: word }),
  fc.record({ t: fc.constant('move' as const), from: scene, to: scene }),
  fc.record({ t: fc.constant('discard' as const), scene }),
  fc.record({ t: fc.constant('field' as const), name: word, value: word }),
  fc.record({ t: fc.constant('review' as const), scene, hash: word }),
);
const state = (p: Y.Doc) => JSON.stringify([readSceneRecords(p, 'd'), readElementRecords(p)]);

describe('breakdown undo', () => {
  test('undoing every step restores the starting sheets, notes and element records', () => {
    fc.assert(
      fc.property(fc.array(op, { minLength: 1, maxLength: 10 }), (ops) => {
        const p = new Y.Doc();
        setSceneNotes(p, 'd', 's1', 'First notes');
        setSceneNotes(p, 'd', 's2', 'Second notes');
        addManualItem(p, 'd', 's1', { category: 'props', name: 'Lamp' });
        patchElement(p, 'props:lamp', { name: 'Lamp', category: 'props' }, { status: 'Ready' });
        const before = state(p);
        const history = breakdownHistory(p);
        for (const o of ops) {
          breakdownEdit(p, () => {
            if (o.t === 'add') addManualItem(p, 'd', o.scene, { category: 'props', name: o.name });
            else if (o.t === 'remove') removeManualItem(p, 'd', o.scene, `props:${o.name.toLowerCase()}`);
            else if (o.t === 'move') moveSceneRecord(p, 'd', o.from, o.to);
            else if (o.t === 'discard') removeSceneRecord(p, 'd', o.scene);
            else if (o.t === 'field') patchElement(p, `props:${o.name.toLowerCase()}`, { name: o.name, category: 'props' }, { source: o.value });
            else setSceneSnapshot(p, 'd', o.scene, { number: '1', heading: 'INT. A', hash: o.hash });
          });
          history.stopCapturing();
        }
        while (history.undoStack.length) history.undo();
        expect(state(p)).toBe(before);
      }),
      { numRuns: RUNS },
    );
  });
});
