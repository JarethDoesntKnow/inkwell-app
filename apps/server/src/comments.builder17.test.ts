import { test, expect } from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import { DocValidator } from './docValidators.js';
import { readThreads } from './safeJson.js';

// B67: comment threads are Y.Maps with one Yjs item per message, so concurrent replies, deletions and
// resolutions merge; authors follow each message's own item (B62).
const runs = Number(process.env.FUZZ_RUNS || 100);
const alice = { id: 'alice', name: 'Alice' }, bob = { id: 'bob', name: 'Bob' }, carol = { id: 'carol', name: 'Carol' }, admin = { id: 'admin', name: 'Admin' };
const users = [alice, bob, carol, admin];
const moderate = { mayModerate: (u: { id: string }) => u.id === 'admin' };
const message = (id: string, text: string, user?: { id: string; name: string }) => ({ id, text, ts: 1, mentions: [], ...(user ? { author: user.id, authorName: user.name } : {}) });
/** A thread as the web client writes it. */
function thread(fields: Record<string, unknown>, messages: Record<string, unknown>[]) {
  const map = new Y.Map<unknown>();
  for (const [k, v] of Object.entries(fields)) map.set(k, v);
  const arr = new Y.Array<unknown>(); arr.push(messages); map.set('messages', arr);
  return map;
}
const messagesOf = (doc: Y.Doc, key = 't') => (doc.getMap<any>('threads').get(key)?.get('messages') as Y.Array<any> | undefined)?.toArray() || [];
const reload = (doc: Y.Doc) => { const fresh = new Y.Doc(); Y.applyUpdate(fresh, Y.encodeStateAsUpdate(doc)); new DocValidator(fresh, 'comments', moderate); return fresh; };

test('B67 concurrent offline replies, deletions and resolutions merge in any delivery order, for any client ids', () => {
  const device = fc.record({ user: fc.integer({ min: 0, max: 3 }), replies: fc.integer({ min: 0, max: 3 }), resolve: fc.boolean(), deleteOwn: fc.boolean() });
  fc.assert(fc.property(fc.array(device, { minLength: 2, maxLength: 4 }), fc.uniqueArray(fc.integer({ min: 1, max: 2 ** 31 - 1 }), { minLength: 5, maxLength: 5 }), fc.func(fc.integer()), (devices, ids, order) => {
    const server = new Y.Doc(); server.clientID = ids[4];
    const guard = new DocValidator(server, 'comments', moderate);
    server.getMap('threads').set('t', thread({ id: 't', author: 'alice', resolved: false, createdAt: 1 }, [message('a', 'Alice root', alice)])); guard.run(alice);
    (server.getMap<any>('threads').get('t').get('messages') as Y.Array<unknown>).push([message('b', 'Bob root', bob)]); guard.run(bob);
    const baseline = Y.encodeStateVector(server), seed = Y.encodeStateAsUpdate(server);
    const updates = devices.map((d, i) => {
      const doc = new Y.Doc(); doc.clientID = ids[i]; Y.applyUpdate(doc, seed);
      const t = doc.getMap<any>('threads').get('t'), arr = t.get('messages') as Y.Array<any>;
      for (let k = 0; k < d.replies; k++) arr.push([message(`r${i}-${k}`, `reply ${i}.${k}`)]);
      if (d.resolve) t.set('resolved', true);
      if (d.deleteOwn) { const at = arr.toArray().findIndex(m => m.author === users[d.user].id); if (at >= 0) arr.delete(at, 1); }
      const update = Y.encodeStateAsUpdate(doc, baseline); doc.destroy();
      return { update, user: users[d.user] };
    });
    const delivery = updates.map((u, i) => [order(i), i, u] as const).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(x => x[2]);
    for (const { update, user } of delivery) { Y.applyUpdate(server, update); guard.run(user); }
    const expected = devices.flatMap((d, i) => Array.from({ length: d.replies }, (_, k) => ({ id: `r${i}-${k}`, author: users[d.user].id })));
    const roots = [['a', 'alice'], ['b', 'bob']].filter(([, who]) => !devices.some(d => d.deleteOwn && users[d.user].id === who)).map(([id, author]) => ({ id, author }));
    const resolved = devices.some(d => d.resolve && ['alice', 'admin'].includes(users[d.user].id));
    for (const doc of [server, reload(server)]) {
      const got = messagesOf(doc).map(m => ({ id: m.id, author: m.author }));
      expect(got.filter(m => m.id.startsWith('r')).sort((a, b) => a.id.localeCompare(b.id))).toEqual(expected.sort((a, b) => a.id.localeCompare(b.id)));
      expect(got.filter(m => !m.id.startsWith('r'))).toEqual(roots);
      expect(doc.getMap<any>('threads').get('t').get('resolved')).toBe(resolved);
      expect(doc.getMap<any>('threads').get('t').get('author')).toBe('alice');
    }
    server.destroy();
  }), { numRuns: runs });
});

for (const replyFirst of [false, true]) for (const deleter of [alice, carol]) test(`B67 a reply concurrent with removing the thread survives, replyFirst=${replyFirst}, deleter=${deleter.id}`, () => {
  // alice removes her only message (and with it the thread, as the panel does); carol removes it without permission
  const server = new Y.Doc();
  const guard = new DocValidator(server, 'comments', moderate);
  server.getMap('threads').set('t', thread({ id: 't', author: 'alice', createdAt: 1 }, [message('a', 'Alice root', alice)])); guard.run(alice);
  const seed = Y.encodeStateAsUpdate(server), sv = Y.encodeStateVector(server);
  const remover = new Y.Doc(); Y.applyUpdate(remover, seed); remover.getMap('threads').delete('t');
  const replier = new Y.Doc(); Y.applyUpdate(replier, seed); (replier.getMap<any>('threads').get('t').get('messages') as Y.Array<unknown>).push([message('r', 'Bob reply')]);
  const steps = [() => { Y.applyUpdate(server, Y.encodeStateAsUpdate(remover, sv)); guard.run(deleter); }, () => { Y.applyUpdate(server, Y.encodeStateAsUpdate(replier, sv)); guard.run(bob); }];
  for (const step of replyFirst ? steps.reverse() : steps) step();
  const expected = [...(deleter === carol ? [{ id: 'a', author: 'alice' }] : []), { id: 'r', author: 'bob' }];
  for (const doc of [server, reload(server)]) expect(messagesOf(doc).map(m => ({ id: m.id, author: m.author }))).toEqual(expected);
});

for (const clientFirst of [false, true]) for (const lowerClient of [false, true]) test(`B67 legacy JSON threads migrate on load with authors; an offline copy converting one keeps its reply, clientFirst=${clientFirst}, lowerClient=${lowerClient}`, () => {
  const legacy = new Y.Doc();
  legacy.getMap('threads').set('t', { id: 't', author: 'alice', resolved: false, createdAt: 1, authorshipItem: '1:0', messages: [{ ...message('a', 'Alice root', alice), authorshipItem: '1:0:0' }, { ...message('b', 'Bob root', bob), authorshipItem: '1:0:1' }] });
  const stored = Y.encodeStateAsUpdate(legacy);
  // a browser copy, offline since before the upgrade, converts the thread (as the panel does) and replies
  const offline = new Y.Doc(); offline.clientID = lowerClient ? 1 : 2 ** 31 - 1; Y.applyUpdate(offline, stored);
  const sv = Y.encodeStateVector(offline);
  const old = offline.getMap<any>('threads').get('t');
  const strip = ({ authorshipItem: _, ...rest }: any) => rest;
  const { messages, ...fields } = strip(old);
  offline.getMap('threads').set('t', thread(fields, messages.map(strip)));
  (offline.getMap<any>('threads').get('t').get('messages') as Y.Array<unknown>).push([message('r', 'Carol offline reply')]);
  const reply = Y.encodeStateAsUpdate(offline, sv);
  const server = new Y.Doc(); server.clientID = 1000;
  Y.applyUpdate(server, stored);
  let guard: DocValidator | undefined;
  const load = () => { guard = new DocValidator(server, 'comments', moderate); };
  const deliver = () => { Y.applyUpdate(server, reply); guard?.run(carol); };
  if (clientFirst) { deliver(); load(); } else { load(); deliver(); }
  expect(server.getMap('threads').get('t')).toBeInstanceOf(Y.Map);
  for (const doc of [server, reload(server)]) {
    expect(messagesOf(doc)).toEqual([message('a', 'Alice root', alice), message('b', 'Bob root', bob), message('r', 'Carol offline reply', ...(clientFirst ? [] : [carol]))]);
    expect(readThreads(doc).map(t => [t.id, t.messages.length])).toEqual([['t', 3]]);
  }
});

test('B67 a permitted resolution concurrent with a refused one is kept in either delivery order', () => {
  for (const authorFirst of [false, true]) for (const lower of [false, true]) {
    const server = new Y.Doc(); server.clientID = 500;
    const guard = new DocValidator(server, 'comments', moderate);
    server.getMap('threads').set('t', thread({ id: 't', author: 'alice', resolved: false, createdAt: 1 }, [message('a', 'Root', alice)])); guard.run(alice);
    const seed = Y.encodeStateAsUpdate(server), sv = Y.encodeStateVector(server);
    const edit = (client: number) => { const d = new Y.Doc(); d.clientID = client; Y.applyUpdate(d, seed); d.getMap<any>('threads').get('t').set('resolved', true); return Y.encodeStateAsUpdate(d, sv); };
    const permitted = edit(lower ? 10 : 9000), refused = edit(lower ? 9000 : 10);
    const steps = [() => { Y.applyUpdate(server, refused); guard.run(bob); }, () => { Y.applyUpdate(server, permitted); guard.run(alice); }];
    for (const step of authorFirst ? steps.reverse() : steps) step();
    expect(server.getMap<any>('threads').get('t').get('resolved')).toBe(true);
  }
});
