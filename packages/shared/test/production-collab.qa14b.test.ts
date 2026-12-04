import { test, expect } from 'vitest';
import * as Y from 'yjs';
import { createElement, patchElement, readElementRecord, ELEMENT_FIELDS_MAP } from '@inkwell/shared/modules/breakdown';

const sync = (a: Y.Doc, b: Y.Doc) => { Y.applyUpdate(b, Y.encodeStateAsUpdate(a, Y.encodeStateVector(b))); Y.applyUpdate(a, Y.encodeStateAsUpdate(b, Y.encodeStateVector(a))); };
function pair() {
  const a = new Y.Doc(); a.clientID = 900; const b = new Y.Doc(); b.clientID = 1000;
  const id = createElement(a, 'props', 'Lamp'); sync(a, b); return { a, b, id };
}

test('B34 an honest writer whose clock is an hour slow still beats a value it has seen', () => {
  const { a, b, id } = pair();
  patchElement(a, id, { name: 'Lamp', category: 'props' }, { source: 'first' }); sync(a, b);
  const real = Date.now; Date.now = () => real() - 3600_000;
  try { patchElement(b, id, { name: 'Lamp', category: 'props' }, { source: 'second' }); } finally { Date.now = real; }
  sync(a, b);
  expect([readElementRecord(a, id)?.source, readElementRecord(b, id)?.source]).toEqual(['second', 'second']);
});

for (const stamp of [2 ** 53, Number.MAX_VALUE, Infinity, NaN, -1]) test(`B34 one far-future stamp (${stamp}) anywhere in the project does not stop later edits from winning`, () => {
  const { a, b, id } = pair();
  const other = createElement(a, 'props', 'Chair');
  // A badly skewed (or hostile) copy stamps a field of another element far in the future.
  a.getMap(ELEMENT_FIELDS_MAP).set(`${other}|notes|900`, { v: 'skewed', t: stamp });
  patchElement(a, id, { name: 'Lamp', category: 'props' }, { source: 'from a' }); sync(a, b);
  // b sees "from a" and edits afterwards: its edit must win on every copy.
  patchElement(b, id, { name: 'Lamp', category: 'props' }, { source: 'from b, later' }); sync(a, b);
  expect(readElementRecord(a, id)?.source, 'a later edit after seeing the value lost the tie-break').toBe('from b, later');
  // and a's next edit after seeing b's must win in turn
  patchElement(a, id, { name: 'Lamp', category: 'props' }, { source: 'from a, latest' }); sync(a, b);
  expect(readElementRecord(b, id)?.source).toBe('from a, latest');
});
