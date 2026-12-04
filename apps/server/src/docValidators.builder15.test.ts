import { test, expect, vi } from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import { createElement, patchElement, readElementRecord, resolveElement, ELEMENT_FIELDS_MAP } from '@inkwell/shared/modules/breakdown';
import { DocValidator } from './docValidators.js';

const MAX_COUNTER_DIGITS = 10_000;
const runs = Number(process.env.FUZZ_RUNS || 100);

// B65: the server never rewrites element-field counters; it may only drop runaway incoming ones.
test('project counters of any width are stored unchanged and an observed write still wins at any time', () => {
  fc.assert(fc.property(fc.integer({ min: 1, max: MAX_COUNTER_DIGITS }), fc.integer({ min: 0, max: 2 ** 52 }), (digits, now) => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    try {
      const server = new Y.Doc();
      const id = createElement(server, 'props', 'Lamp');
      const validator = new DocValidator(server, 'project');
      const hostile = { v: 'hostile', t: '9'.repeat(digits) };
      server.getMap(ELEMENT_FIELDS_MAP).set(`${id}|source|9000`, hostile);
      validator.run();
      expect(server.getMap<any>(ELEMENT_FIELDS_MAP).get(`${id}|source|9000`)).toEqual(hostile);
      const client = new Y.Doc();
      Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
      patchElement(client, id, { name: 'Lamp', category: 'props' }, { source: 'observed' });
      Y.applyUpdate(server, Y.encodeStateAsUpdate(client));
      validator.run();
      Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
      clock.mockReturnValue(Number.MAX_SAFE_INTEGER);
      for (const doc of [server, client]) expect(readElementRecord(doc, id)?.source).toBe('observed');
      server.destroy(); client.destroy();
    } finally { clock.mockRestore(); }
  }), { numRuns: Math.min(runs, 200) });
});

test('inert counters are retained unchanged regardless of arrival', () => {
  const server = new Y.Doc(), id = createElement(server, 'props', 'Lamp');
  const validator = new DocValidator(server, 'project');
  patchElement(server, id, {name:'Lamp',category:'props'}, {source:'honest'});
  for (const width of [21, 10000, 10001, 20000]) {
    const value = {v:'hostile',t:'9'.repeat(width)};
    server.getMap(ELEMENT_FIELDS_MAP).set(`${id}|source|${width}`, value);
    validator.run();
    expect(server.getMap(ELEMENT_FIELDS_MAP).get(`${id}|source|${width}`)).toEqual(value);
    expect(resolveElement(server,id)?.source).toBe('honest');
  }
  server.destroy();
});

test('B65 permuted delivery across validation boundaries picks the same winner as in-order delivery', () => {
  const write = fc.record({ writer: fc.integer({ min: 1, max: 99999 }), width: fc.oneof(fc.integer({ min: 1, max: 60 }), fc.constant(MAX_COUNTER_DIGITS + 5)), digit: fc.integer({ min: 1, max: 9 }) });
  fc.assert(fc.property(fc.uniqueArray(write, { minLength: 1, maxLength: 7, selector: w => w.writer }), fc.boolean(), fc.integer({ min: 0, max: 7 }), fc.func(fc.integer()), (writes, tie, observing, order) => {
    const base = new Y.Doc();
    const id = createElement(base, 'props', 'Lamp');
    const seed = Y.encodeStateAsUpdate(base);
    // concurrent writes, optionally all with the same counter, and one write that observed a prefix of them
    const docs = writes.map((w, i) => {
      const d = new Y.Doc(); d.clientID = 1_000_000 + i; Y.applyUpdate(d, seed);
      d.getMap(ELEMENT_FIELDS_MAP).set(`${id}|source|${w.writer}`, { v: `w${w.writer}`, t: tie ? '7'.repeat(20) : String(w.digit).repeat(w.width) });
      return d;
    });
    const updates = docs.map(d => Y.encodeStateAsUpdate(d, Y.encodeStateVector(base)));
    const observer = new Y.Doc(); observer.clientID = 2_000_000; Y.applyUpdate(observer, seed);
    for (const u of updates.slice(0, observing)) Y.applyUpdate(observer, u);
    {
      const sv = Y.encodeStateVector(observer);
      patchElement(observer, id, { name: 'Lamp', category: 'props' }, { source: 'observer' });
      updates.push(Y.encodeStateAsUpdate(observer, sv));
    }
    // the expected winner: every write except runaway counters, with no server in between
    const reference = new Y.Doc(); Y.applyUpdate(reference, seed);
    for (const u of updates) Y.applyUpdate(reference, u);
    const expected = resolveElement(reference, id)?.source;
    const permuted = updates.map((u, i) => [order(i), i, u] as const).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(x => x[2]);
    for (const delivery of [updates, permuted, [...updates].reverse()]) {
      const server = new Y.Doc(); Y.applyUpdate(server, seed);
      const validator = new DocValidator(server, 'project');
      // validation boundaries fall between some updates and not others
      delivery.forEach((u, i) => { Y.applyUpdate(server, u); if (order(i + 100) % 2 === 0) validator.run(); });
      validator.run();
      expect(resolveElement(server, id)?.source).toBe(expected);
      for (const [key, v] of server.getMap<any>(ELEMENT_FIELDS_MAP)) expect(v).toEqual(reference.getMap<any>(ELEMENT_FIELDS_MAP).get(key));
      server.destroy();
    }
    for (const d of [base, observer, reference, ...docs]) d.destroy();
  }), { numRuns: runs });
});

test('a client that saw a hostile counter still wins afterwards', () => {
  const server = new Y.Doc();
  const id = createElement(server, 'props', 'Lamp');
  const validator = new DocValidator(server, 'project');
  const client = new Y.Doc();
  client.getMap(ELEMENT_FIELDS_MAP).set(`${id}|source|hostile`, { v: 'hostile', t: '9'.repeat(30) });
  Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
  patchElement(client, id, { name: 'Lamp', category: 'props' }, { source: 'observed' });
  Y.applyUpdate(server, Y.encodeStateAsUpdate(client));
  validator.run();
  Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
  for (const doc of [server, client]) expect(readElementRecord(doc, id)?.source).toBe('observed');
});

const messagesOf = (doc: Y.Doc, kind: 'chat' | 'comments') => kind === 'chat' ? doc.getArray<any>('messages').toArray() : doc.getMap<any>('threads').get('t').toJSON().messages;
const write = (doc: Y.Doc, kind: 'chat' | 'comments', messages: Record<string, unknown>[], author = 'original') => {
  const thread = kind === 'comments' ? doc.getMap<any>('threads').get('t') : undefined;
  // a new comment thread starts as an older JSON thread; later writes go to its items
  if (kind === 'comments' && !(thread instanceof Y.Map)) { doc.getMap('threads').set('t', { id: 't', author, messages }); return; }
  if (thread && thread.get('author') !== author) thread.set('author', author);
  // preserve retained items. A rewrite is a new insertion under B62.
  const arr: Y.Array<any> = thread ? thread.get('messages') : doc.getArray<any>('messages');
  const current = arr.toArray();
  let retained = 0;
  while (retained < current.length && retained < messages.length && current[retained].text === messages[retained].text) retained++;
  arr.delete(retained, arr.length - retained);
  arr.push(messages.slice(retained));
};

for (const kind of ['chat', 'comments'] as const) {
  test(`${kind} binds new authors and preserves existing authors`, () => {
    const doc = new Y.Doc();
    const old = { id: 'old', text: 'saved', author: 'original', authorName: 'Original', ts: 1, mentions: [] };
    write(doc, kind, [old]);
    const validator = new DocValidator(doc, kind);
    const forged = { ...old, id: 'new', author: 'forged', authorName: 'Forged' };
    write(doc, kind, [old, forged], 'forged');
    validator.run({ id: 'actual', name: 'Actual' });
    const messages = messagesOf(doc, kind);
    expect(messages[0]).toEqual(old);
    expect(messages[1]).toMatchObject({ author: 'actual', authorName: 'Actual' });
    if (kind === 'comments') expect(doc.getMap<any>('threads').get('t').get('author')).toBe('original');
  });

  test(`${kind} authorship can't be taken by reusing an id, rewriting an author or omitting ids`, () => {
    const doc = new Y.Doc();
    const old = { id: 'old', text: 'saved', author: 'ada', authorName: 'Ada', ts: 1, mentions: [] };
    const legacy = { text: 'no id', author: 'bob', authorName: 'Bob', ts: 2 };
    write(doc, kind, [old, legacy]);
    const validator = new DocValidator(doc, kind);
    // same id, new words, claimed for Ada; and the saved messages relabelled
    write(doc, kind, [{ ...old, author: 'eve', authorName: 'Eve' }, { ...legacy, author: 'eve' }, { ...old, text: 'I resign' }], 'eve');
    validator.run({ id: 'eve', name: 'Eve' });
    expect(messagesOf(doc, kind)).toEqual([old, legacy, { ...old, text: 'I resign', author: 'eve', authorName: 'Eve' }]);
    // someone else's later change leaves every earlier author alone
    write(doc, kind, [...messagesOf(doc, kind), { id: 'r', text: 'reply', author: 'cal', authorName: 'Cal', ts: 3, mentions: [] }]);
    validator.run({ id: 'cal', name: 'Cal' });
    expect(messagesOf(doc, kind).map((m: any) => m.author)).toEqual(['ada', 'bob', 'eve', 'cal']);
  });
}
