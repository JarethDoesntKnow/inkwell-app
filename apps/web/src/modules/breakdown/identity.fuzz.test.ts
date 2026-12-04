import { test, expect, vi } from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import { addManualItem, createElement, elementRecordsById, patchElement, readElementRecords, readSceneRecords, removeElement, removeManualItem, resolveElement, scriptWithElementNames } from '@inkwell/shared/modules/breakdown';
import { setTagDef } from '@inkwell/shared/modules/tagging-filters';
import { ydocToScript } from '@inkwell/shared/kernel';
import { renameElement } from './rename';

function merge(a: Y.Doc, b: Y.Doc) {
  const x = Y.encodeStateAsUpdate(a), y = Y.encodeStateAsUpdate(b);
  Y.applyUpdate(a, y); Y.applyUpdate(b, x);
}
test('identity property: skewed offline renames, reuse, tags and stale field writes converge', () => {
  fc.assert(fc.property(
    fc.integer({ min: 10, max: 100000 }), fc.integer({ min: 100001, max: 200000 }),
    fc.array(fc.record({ who: fc.boolean(), op: fc.integer({ min: 0, max: 7 }), name: fc.constantFrom('Seed', 'Copper', 'Silver', 'Gold'), skew: fc.integer({ min: -1000000, max: 1000000 }) }), { minLength: 1, maxLength: 60 }),
    (aid, bid, ops) => {
      const a = new Y.Doc(); a.clientID = 1;
      const id = createElement(a, 'props', 'Seed');
      patchElement(a, id, { name: 'Seed', category: 'props' }, { notes: 'keep' });
      const b = new Y.Doc(); Y.applyUpdate(b, Y.encodeStateAsUpdate(a)); a.clientID = aid; b.clientID = bid;
      const scripts = [new Y.Doc(), new Y.Doc()];
      const created = new Set([id]);
      try {
        ops.forEach((o, n) => {
          const d = o.who ? a : b, script = scripts[o.who ? 0 : 1];
          vi.spyOn(Date, 'now').mockReturnValue(10000000 + o.skew);
          if (o.op === 0) renameElement(d, [], id, o.name);
          if (o.op === 1) patchElement(d, id, { name: 'Seed', category: 'props' }, { source: String(n) });
          if (o.op === 2) addManualItem(d, 'doc', 'scene', { category: 'props', name: 'Seed', elementId: id });
          if (o.op === 3) removeManualItem(d, 'doc', 'scene', id);
          if (o.op === 4) setTagDef(script, { id: 'tag', name: 'Seed', elementId: id, element: true, category: 'props', color: '' });
          if (o.op === 5) {
            merge(a, b);
            const costume = createElement(a, 'wardrobe', 'Costume ' + n);
            created.add(costume);
            if (o.who) { removeElement(a, costume); created.delete(costume); }
            merge(a, b);
          }
          if (o.op === 6) merge(a, b);
          if (o.op === 7) {
            merge(a, b);
            // Reuse a former name once every writer has seen it become free.
            const former = ['Seed', 'Copper', 'Silver', 'Gold'].find(name => !readElementRecords(a)['props:' + name.toLowerCase()]);
            if (former) { created.add(createElement(a, 'props', former)); merge(a, b); }
          }
          expect(resolveElement(d, id)?.id).toBe(id);
        });
        merge(a, b);
        expect(elementRecordsById(a)).toEqual(elementRecordsById(b));
        expect(Object.keys(elementRecordsById(a)).sort()).toEqual([...created].sort());
        expect(Object.keys(readElementRecords(a))).toHaveLength(created.size);
        expect(resolveElement(a, id)?.notes).toBe('keep');
        expect(readSceneRecords(a, 'doc')).toEqual(readSceneRecords(b, 'doc'));
        for (const s of scripts) {
          const tags = scriptWithElementNames(a, ydocToScript(s)).meta.tags || [];
          for (const t of tags) expect(t.name).toBe(resolveElement(a, id)?.name);
        }
      } finally { vi.restoreAllMocks(); }
    }), { numRuns: Number((globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.FUZZ_RUNS || 100) });
});

test('two offline identities claiming one name remain visible with their own fields', () => {
  const a = new Y.Doc();
  const first = createElement(a, 'props', 'First'), second = createElement(a, 'props', 'Second');
  patchElement(a, first, { name: 'First', category: 'props' }, { notes: 'first fields' });
  patchElement(a, second, { name: 'Second', category: 'props' }, { notes: 'second fields' });
  const b = new Y.Doc(); Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  renameElement(a, [], first, 'Shared');
  renameElement(b, [], second, 'Shared');
  merge(a, b);
  expect(readElementRecords(a)).toEqual(readElementRecords(b));
  expect(Object.keys(readElementRecords(a))).toHaveLength(2);
  expect(resolveElement(a, first)?.notes).toBe('first fields');
  expect(resolveElement(a, second)?.notes).toBe('second fields');
});

test('reused creation name does not intercept writes addressed to the original identity', () => {
  const d = new Y.Doc();
  const original = createElement(d, 'props', 'Lamp');
  renameElement(d, [], original, 'Lantern');
  const reused = addManualItem(d, 'doc', 'scene', { category: 'props', name: 'Lamp' })!;
  expect(reused).not.toBe(original);
  patchElement(d, original, { name: 'Lamp', category: 'props' }, { source: 'original supplier' });
  patchElement(d, reused, { name: 'Lamp', category: 'props' }, { source: 'new supplier' });
  expect(resolveElement(d, original)?.source).toBe('original supplier');
  expect(resolveElement(d, reused)?.source).toBe('new supplier');
});
