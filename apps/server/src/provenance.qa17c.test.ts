import { test, expect } from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import { DocValidator } from './docValidators.js';

const alice = { id: 'alice', name: 'Alice' }, bob = { id: 'bob', name: 'Bob' };
test('QA17c copied, duplicated and stripped comment provenance cannot authorize new words', () => {
  fc.assert(fc.property(fc.string(), fc.constantFrom('copy', 'duplicate', 'strip'), (text, attack) => {
    const d = new Y.Doc();
    const guard = new DocValidator(d, 'comments', { mayModerate: () => false });
    const threads = d.getMap<any>('threads');
    threads.set('a', { id: 'a', messages: [{ text: 'Original', ts: 1 }] });
    guard.run(alice);
    // builder: threads are Y.Maps; read them as JSON.
    const saved = threads.get('a').toJSON();
    if (attack === 'copy') threads.set('b', { ...saved, messages: [{ ...saved.messages[0], text }] });
    if (attack === 'duplicate') threads.set('a', { ...saved, messages: [saved.messages[0], { ...saved.messages[0], text }] });
    if (attack === 'strip') threads.set('a', { ...saved, authorshipItem: undefined, messages: [{ text, ts: 1 }] });
    guard.run(bob);
    expect(threads.get('a').toJSON().messages[0]).toEqual(saved.messages[0]);
    if (attack === 'copy') expect(threads.get('b').toJSON().messages[0].author).toBe(bob.id);
    if (attack === 'duplicate') expect(threads.get('a').toJSON().messages[1].author).toBe(bob.id);
    const fresh = new Y.Doc(); Y.applyUpdate(fresh, Y.encodeStateAsUpdate(d));
    new DocValidator(fresh, 'comments', { mayModerate: () => false });
    expect(fresh.getMap<any>('threads').get('a').toJSON().messages[0].author).toBe(alice.id);
    fresh.destroy(); d.destroy();
  }), { numRuns: Number(process.env.FUZZ_RUNS || 100) });
});

test('QA17c legitimate chat text survives validation and wire reload unchanged', () => {
  fc.assert(fc.property(fc.string(), fc.string(), (text, name) => {
    const d = new Y.Doc(); const guard = new DocValidator(d, 'chat');
    d.getArray('messages').push([{ id: 'legitimate', text, ts: 123, mentions: ['alice'] }]);
    guard.run({ id: 'bob', name });
    const fresh = new Y.Doc(); Y.applyUpdate(fresh, Y.encodeStateAsUpdate(d));
    new DocValidator(fresh, 'chat');
    expect(fresh.getArray('messages').get(0)).toMatchObject({ text, authorName: name, author: 'bob', ts: 123, mentions: ['alice'] });
    fresh.destroy(); d.destroy();
  }), { numRuns: Number(process.env.FUZZ_RUNS || 100) });
});
