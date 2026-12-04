import { test, expect } from 'vitest';
import * as Y from 'yjs';
import { DocValidator } from './docValidators.js';

for (const kind of ['chat', 'comments'] as const) {
  test(`B60 ${kind}: deleting the first identical message preserves the second sender`, () => {
    const doc = new Y.Doc();
    const validator = new DocValidator(doc, kind);
    const message = { id: 'duplicate', text: 'Same words', ts: 1, mentions: [] };
    // builder: thread edits retain their server-issued provenance.
    const write = (messages: unknown[]) => kind === 'chat'
      ? doc.transact(() => {
        // builder: retain surviving Yjs items; replacing the array creates fresh messages.
        const a = doc.getArray('messages');
        for (let i = a.length - 1; i >= 0; i--) if (!messages.includes(a.get(i))) a.delete(i, 1);
        const retained = a.toArray();
        a.push(messages.filter(m => !retained.includes(m)));
      })
      // builder: threads are Y.Maps; a whole-thread write spreads its JSON.
      : doc.getMap('threads').set('t', { ...doc.getMap<any>('threads').get('t')?.toJSON(), id: 't', author: 'alice', messages });
    const read = (): any[] => kind === 'chat' ? doc.getArray('messages').toArray() : (doc.getMap<any>('threads').get('t')).toJSON().messages; // builder: Y.Map thread
    write([{ ...message, author: 'alice', authorName: 'Alice' }]);
    validator.run({ id: 'alice', name: 'Alice' });
    write([...read(), { ...message, author: 'bob', authorName: 'Bob' }]);
    validator.run({ id: 'bob', name: 'Bob' });
    expect(read().map(m => m.author)).toEqual(['alice', 'bob']);
    write([read()[1]]);
    validator.run({ id: 'bob', name: 'Bob' });
    expect(read()[0].author).toBe('bob');
    doc.destroy();
  });
  test(`B60 ${kind}: replaying a removed message belongs to the new sending connection`, () => {
    const doc = new Y.Doc();
    const validator = new DocValidator(doc, kind);
    const saved = { id: 'saved', text: 'Approved', ts: 1, mentions: [], author: 'alice', authorName: 'Alice' };
    // builder: thread edits retain their server-issued provenance.
    const write = (messages: unknown[]) => kind === 'chat'
      ? doc.transact(() => {
        // builder: retain surviving Yjs items; replacing the array creates fresh messages.
        const a = doc.getArray('messages');
        for (let i = a.length - 1; i >= 0; i--) if (!messages.includes(a.get(i))) a.delete(i, 1);
        const retained = a.toArray();
        a.push(messages.filter(m => !retained.includes(m)));
      })
      // builder: threads are Y.Maps; a whole-thread write spreads its JSON.
      : doc.getMap('threads').set('t', { ...doc.getMap<any>('threads').get('t')?.toJSON(), id: 't', author: 'alice', messages });
    write([saved]); validator.run({ id: 'alice', name: 'Alice' });
    write([]); validator.run({ id: 'bob', name: 'Bob' });
    write([saved]); validator.run({ id: 'bob', name: 'Bob' });
    const messages: any[] = kind === 'chat' ? doc.getArray('messages').toArray() : doc.getMap<any>('threads').get('t').toJSON().messages; // builder: Y.Map thread
    expect(messages[0].author).toBe('bob');
    doc.destroy();
  });
}
