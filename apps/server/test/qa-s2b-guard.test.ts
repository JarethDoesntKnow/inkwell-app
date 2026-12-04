import { expect, test } from 'vitest';
import * as Y from 'yjs';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { anchorShot, parseKey, readRegisters, shotSources } from '@inkwell/shared/modules/shot-list';
import { replaceScriptInYdoc } from '@inkwell/shared/kernel';
import { guard } from '../src/modules/shot-list/guard.js';

// S13: the sync guard is the only server check that keeps an editor's socket from covering
// another writer's locked line or linking an image from outside the project. These cases send
// the kind of update a hostile client can produce: one transaction that writes the same
// register key twice. Yjs encodes the second item with an origin pointing at the first, so it
// carries no parent or key, and the first item is already garbage-collected.

const docId = 'qa-s2b-script';
const script = parseFountain('INT. ROOM - DAY\n\nFree line.\n\nLocked line.');
const source = shotSources(script);
const [, free, locked] = [...source.printable.keys()];
source.lines.get(locked)!.lockedBy = 'lock-holder';
const serverScript = new Y.Doc();
replaceScriptInYdoc(serverScript, script);

function validator(knownAssets: string[] = []) {
  const db = {
    prepare: (sql: string) => ({
      get: (...args: unknown[]) => sql.includes('production_media') ? (knownAssets.includes(String(args[0])) ? { 1: 1 } : undefined) : { 1: 1 },
    }),
  };
  const readDoc = () => {
    const copy = new Y.Doc();
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(serverScript));
    return copy;
  };
  return guard({ db, readDoc } as never);
}

function check(client: Y.Doc, server = new Y.Doc(), knownAssets: string[] = []) {
  const structs = Y.decodeUpdate(Y.encodeStateAsUpdate(client, Y.encodeStateVector(server))).structs;
  return () => validator(knownAssets)({ name: 'project:qa-s2b', userId: 'another-editor', document: server, structs } as never);
}

/** Overwrite unsaved writes of `field` in `map` with `value`, inside the caller's transaction. */
function overwrite(doc: Y.Doc, map: string, field: string, from: string, value: string, saved?: Y.Doc) {
  const target = doc.getMap(map);
  for (const [entry, raw] of target) {
    if (saved?.getMap(map).has(entry)) continue;
    const parts = parseKey(entry, 4);
    const envelope = raw as { v: unknown; t: [number, number]; w: string };
    if (parts?.[2] === field && envelope.v === from) target.set(entry, { ...envelope, v: value });
  }
}

const refLines = (doc: Y.Doc) => [...readRegisters(doc, docId).data.get('shotRefFields')!.values()].map(fields => fields.get('lineId'));

test('control: a direct reference to another writer’s locked line is refused', () => {
  const client = new Y.Doc();
  anchorShot(client, docId, source, [locked], () => false, { title: 'Direct' });
  expect(check(client)).toThrow('A shot source line is locked.');
});

test('a reference rewritten to a locked line in the same update is refused', () => {
  const client = new Y.Doc();
  client.transact(() => {
    anchorShot(client, docId, source, [free], () => false, { title: 'Two writes' });
    overwrite(client, 'shotRefFields', 'lineId', free, locked);
  });
  // The register now covers the locked line once the update is applied.
  expect(refLines(client)).toEqual([locked]);
  expect(check(client)).toThrow('A shot source line is locked.');
});

test('a relink of an existing shot rewritten to a locked line in the same update is refused', () => {
  const server = new Y.Doc();
  const shotId = anchorShot(server, docId, source, [free], () => false, { title: 'Saved shot' });
  const client = new Y.Doc();
  Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
  client.transact(() => {
    anchorShot(client, docId, source, [free], () => false, { shotId });
    overwrite(client, 'shotRefFields', 'lineId', free, locked, server);
  });
  expect(refLines(client)).toContain(locked);
  expect(check(client, server)).toThrow('A shot source line is locked.');
});

test('an image asset rewritten to one outside the project in the same update is refused', () => {
  const owned = crypto.randomUUID(), foreign = crypto.randomUUID();
  const client = new Y.Doc();
  const key = JSON.stringify([docId, crypto.randomUUID(), 'assetId', crypto.randomUUID()]);
  client.transact(() => {
    client.getMap('shotImageFields').set(key, { v: owned, t: [Date.now(), 0], w: 'writer' });
    client.getMap('shotImageFields').set(key, { v: foreign, t: [Date.now(), 0], w: 'writer' });
  });
  expect(check(client, new Y.Doc(), [owned])).toThrow('Image is unavailable in this project.');
});

test('a write to an unavailable script bypassed by an invalid first write in the same update is refused', () => {
  const foreignDocId = 'deleted-or-foreign-script';
  const db = {
    prepare: (sql: string) => ({
      get: (...args: unknown[]) => sql.includes('documents') ? (args[0] === docId ? { 1: 1 } : undefined) : undefined,
    }),
  };
  const readDoc = () => {
    const copy = new Y.Doc();
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(serverScript));
    return copy;
  };
  const runGuard = guard({ db, readDoc } as never);
  const client = new Y.Doc();
  const key = JSON.stringify([foreignDocId, crypto.randomUUID(), 'exists', crypto.randomUUID()]);
  client.transact(() => {
    // First write fails validField (number instead of boolean), so guard continues without checking docId.
    client.getMap('shotFields').set(key, { v: 123, t: [Date.now(), 0], w: 'writer' });
    // Second write overwrites the same key with a valid boolean; origin points to the first item in structs.
    client.getMap('shotFields').set(key, { v: true, t: [Date.now(), 1], w: 'writer' });
  });
  const server = new Y.Doc();
  const structs = Y.decodeUpdate(Y.encodeStateAsUpdate(client, Y.encodeStateVector(server))).structs;
  expect(() => runGuard({ name: 'project:qa-s2b', userId: 'another-editor', document: server, structs } as never))
    .toThrow('Shot source script is unavailable.');
});

test('S7 prototype-name and separator IDs are still validated against locks and never crash the guard', () => {
  const client = new Y.Doc();
  const weirdShotId = '__proto__:constructor/toString"quote';
  const key = JSON.stringify([docId, weirdShotId, 'lineId', 'hasOwnProperty:op']);
  client.getMap('shotRefFields').set(key, { v: locked, t: [Date.now(), 0], w: '__proto__' });
  expect(check(client)).toThrow('A shot source line is locked.');
});
