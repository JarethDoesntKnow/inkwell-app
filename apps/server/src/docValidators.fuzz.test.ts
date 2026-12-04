import { test, expect } from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import { validateDocument, type DocKind } from './docValidators.js';
import { guardScript } from './lineLocks.js';
import { jsonText, readChat, readThreads, readMind } from './safeJson.js';

for (const kind of ['script', 'project', 'comments', 'chat', 'mindmap', 'notes'] as DocKind[]) test(`${kind} hostile values survive validation and wire reload safely`, () => {
  fc.assert(fc.property(fc.constantFrom('__proto__', 'constructor', 'toString', 'prototype', 'value'), fc.integer({ min: 0, max: 6 }), (key, choice) => {
    const doc = new Y.Doc();
    const value = () => [null, 12n, new Uint8Array([1, 2]), new Y.Map(), new Y.Doc(), { messages: 'bad' }, { nodes: { root: null } }][choice];
    try {
    doc.getMap('hostile').set(key, value());
    if (kind === 'comments') doc.getMap('threads').set(key, value());
    if (kind === 'chat') doc.getArray('messages').push([value()]);
    if (kind === 'mindmap') doc.getMap('mind').set('nodes', { [key]: value() });
    if (kind === 'script') {
      const line = new Y.XmlElement('line'); line.setAttribute(key, value() as never);
      const text = new Y.XmlText('words'); line.insert(0, [text]); doc.getXmlFragment('prosemirror').insert(0, [line]);
      text.format(0, 3, { [key]: { bad: true } });
    }
    Y.encodeStateAsUpdate(doc);
    } catch { doc.destroy(); return; } // Yjs refuses values that cannot reach the server.
    validateDocument(doc, kind); if (kind === 'script') guardScript(doc);
    const fresh = new Y.Doc(); Y.applyUpdate(fresh, Y.encodeStateAsUpdate(doc));
    validateDocument(fresh, kind); if (kind === 'script') guardScript(fresh);
    expect(() => jsonText([readChat(fresh), readThreads(fresh), readMind(fresh)])).not.toThrow();
    expect(fresh.getMap('hostile').has('__proto__')).toBe(false);
    doc.destroy(); fresh.destroy();
  }), { numRuns: Number(process.env.FUZZ_RUNS || 100) });
});

test('JSON writer handles cycles and deep values', () => {
  const cycle: Record<string, unknown> = { big: 12n, bytes: new Uint8Array([1]) }; cycle.self = cycle;
  expect(() => jsonText(cycle)).not.toThrow();
  let deep: unknown = cycle; for (let i = 0; i < 1000; i++) deep = { deep };
  expect(() => jsonText(deep)).not.toThrow();
});
