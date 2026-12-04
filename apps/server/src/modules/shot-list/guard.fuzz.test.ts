import { expect, test } from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import { replaceScriptInYdoc } from '@inkwell/shared/kernel';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import {
  anchorShot,
  equipment,
  key as makeKey,
  positionBetween,
  presets,
  projectShots,
  readRegisters,
  shotSources,
  writeFields,
  type ProductionMap,
  type Scalar,
} from '@inkwell/shared/modules/shot-list';
import { assertCompleteUpdate } from '../../kernel/sync/validation.js';
import { guard } from './guard.js';

const runs = Number(process.env.FUZZ_RUNS) || 150;
const docId = 'fuzz-script';
const foreignDocId = 'foreign-script';
const ownedAsset = '11111111-1111-4111-8111-111111111111';
const foreignAsset = '22222222-2222-4222-8222-222222222222';
const script = parseFountain('INT. ROOM - DAY\n\nFree line.\n\nLocked line.\n\nThird free line.');
const source = shotSources(script);
const [, freeLine, lockedLine, thirdLine] = [...source.printable.keys()];
source.lines.get(lockedLine)!.lockedBy = 'lock-holder';
const serverScript = new Y.Doc();
replaceScriptInYdoc(serverScript, script);

function makeGuard() {
  const db = {
    prepare: (sql: string) => ({
      get: (...args: unknown[]) => {
        if (sql.includes('production_media')) return args[0] === ownedAsset ? { 1: 1 } : undefined;
        if (sql.includes('documents')) return args[0] === docId ? { 1: 1 } : undefined;
        return undefined;
      },
    }),
  };
  const readDoc = () => {
    const copy = new Y.Doc();
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(serverScript));
    return copy;
  };
  return guard({ db, readDoc } as never);
}

type Scenario = 'lineId' | 'assetId' | 'foreignDoc';
type WriteKind = 'allowed' | 'forbidden' | 'invalid';

function valueFor(scenario: Scenario, kind: WriteKind): unknown {
  if (kind === 'invalid') return scenario === 'foreignDoc' ? 123 : 42;
  if (scenario === 'lineId') return kind === 'allowed' ? freeLine : lockedLine;
  if (scenario === 'assetId') return kind === 'allowed' ? ownedAsset : foreignAsset;
  return true;
}

function mapAndKey(scenario: Scenario): { map: string; key: string } {
  const entityId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const opId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  if (scenario === 'lineId') return { map: 'shotRefFields', key: JSON.stringify([docId, entityId, 'lineId', opId]) };
  if (scenario === 'assetId') return { map: 'shotImageFields', key: JSON.stringify([docId, entityId, 'assetId', opId]) };
  return { map: 'shotFields', key: JSON.stringify([foreignDocId, entityId, 'exists', opId]) };
}

test('property: any chain of 1..N same-key writes in one transaction is validated by resulting state (gc on and off)', () => {
  const runGuard = makeGuard();
  fc.assert(
    fc.property(
      fc.constantFrom<Scenario>('lineId', 'assetId', 'foreignDoc'),
      fc.boolean(), // preExisting in server store
      fc.boolean(), // gc enabled on client
      fc.array(fc.constantFrom<WriteKind>('allowed', 'forbidden', 'invalid'), { minLength: 1, maxLength: 16 }),
      (scenario, preExisting, gc, chain) => {
        const { map, key } = mapAndKey(scenario);
        const server = new Y.Doc();
        if (preExisting) {
          const seedVal = scenario === 'foreignDoc' ? 999 : valueFor(scenario, 'allowed');
          server.getMap(map).set(key, { v: seedVal, t: [1, 0], w: 'seed' });
        }
        const client = new Y.Doc({ gc });
        Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
        client.transact(() => {
          const target = client.getMap(map);
          chain.forEach((kind, i) => {
            target.set(key, { v: valueFor(scenario, kind), t: [10, i], w: 'attacker' });
          });
        });
        const update = Y.encodeStateAsUpdate(client, Y.encodeStateVector(server));
        const structs = Y.decodeUpdate(update).structs;
        const last = chain[chain.length - 1];
        const shouldReject = scenario === 'foreignDoc' ? last !== 'invalid' : last === 'forbidden';

        const call = () => runGuard({ name: 'project:p1', userId: 'another-editor', document: server, structs, update });
        if (shouldReject) expect(call).toThrow();
        else expect(call).not.toThrow();
      },
    ),
    { numRuns: runs },
  );
});

test('property: multi-client merged updates with same-key chains validate the winning resulting state regardless of clientID order', () => {
  const runGuard = makeGuard();
  fc.assert(
    fc.property(
      fc.constantFrom<Scenario>('lineId', 'assetId'),
      fc.array(
        fc.tuple(fc.integer({ min: 1, max: 1_000_000 }), fc.constantFrom<WriteKind>('allowed', 'forbidden')),
        { minLength: 2, maxLength: 5 },
      ),
      (scenario, steps) => {
        const { map, key } = mapAndKey(scenario);
        const merged = new Y.Doc({ gc: false });
        const updates: Uint8Array[] = [];
        const seenClients = new Set<number>();
        let idx = 0;
        for (const [cid, kind] of steps) {
          if (seenClients.has(cid)) continue;
          seenClients.add(cid);
          const peer = new Y.Doc({ gc: false });
          peer.clientID = cid;
          Y.applyUpdate(peer, Y.encodeStateAsUpdate(merged));
          peer.getMap(map).set(key, { v: valueFor(scenario, kind), t: [100, idx++], w: 'w' + cid });
          const u = Y.encodeStateAsUpdate(peer, Y.encodeStateVector(merged));
          Y.applyUpdate(merged, u);
          updates.push(u);
        }
        const combined = Y.mergeUpdates(updates);
        const finalVal = (merged.getMap(map).get(key) as { v?: unknown } | undefined)?.v;
        const shouldReject = finalVal === valueFor(scenario, 'forbidden');
        const server = new Y.Doc();
        const structs = Y.decodeUpdate(combined).structs;
        const call = () => runGuard({ name: 'project:p1', userId: 'another-editor', document: server, structs, update: combined });
        if (shouldReject) expect(call).toThrow();
        else expect(call).not.toThrow();
      },
    ),
    { numRuns: runs },
  );
});

test('out-of-order updates that would leave pendingStructs are rejected immediately', () => {
  const runGuard = makeGuard();
  const { map, key } = mapAndKey('lineId');
  const client = new Y.Doc({ gc: false });
  client.getMap(map).set(key, { v: freeLine, t: [1, 0], w: 'attacker' });
  const sv1 = Y.encodeStateVector(client);
  client.getMap(map).set(key, { v: lockedLine, t: [1, 1], w: 'attacker' });
  const u2 = Y.encodeStateAsUpdate(client, sv1);

  const server = new Y.Doc();
  expect(() => runGuard({
    name: 'project:p1',
    userId: 'another-editor',
    document: server,
    structs: Y.decodeUpdate(u2).structs,
    update: u2,
  })).toThrow('Incomplete collaborative update.');
  expect(() => assertCompleteUpdate(server, u2)).toThrow('Incomplete collaborative update.');
});

test('cross-client missing origin is rejected immediately on both project and script docs', () => {
  const runGuard = makeGuard();
  const { map, key } = mapAndKey('lineId');
  const first = new Y.Doc({ gc: false });
  first.getMap(map).set(key, { v: freeLine, t: [1, 0], w: 'a' });
  const second = new Y.Doc({ gc: false });
  Y.applyUpdate(second, Y.encodeStateAsUpdate(first));
  second.getMap(map).set(key, { v: lockedLine, t: [1, 1], w: 'b' });
  const u2Only = Y.encodeStateAsUpdate(second, Y.encodeStateVector(first));

  const server = new Y.Doc();
  expect(() => runGuard({
    name: 'project:p1',
    userId: 'another-editor',
    document: server,
    structs: Y.decodeUpdate(u2Only).structs,
    update: u2Only,
  })).toThrow('Incomplete collaborative update.');
  expect(() => assertCompleteUpdate(server, u2Only)).toThrow('Incomplete collaborative update.');
});

test('deep same-key overwrite chain resolves without stack overflow', () => {
  const runGuard = makeGuard();
  const { map, key } = mapAndKey('lineId');
  const client = new Y.Doc({ gc: false });
  client.transact(() => {
    const target = client.getMap(map);
    for (let i = 0; i < 4000; i++) {
      target.set(key, { v: i === 3999 ? lockedLine : freeLine, t: [1, i], w: 'attacker' });
    }
  });
  const server = new Y.Doc();
  const update = Y.encodeStateAsUpdate(client);
  const structs = Y.decodeUpdate(update).structs;
  expect(() => runGuard({ name: 'project:p1', userId: 'another-editor', document: server, structs, update }))
    .toThrow('A shot source line is locked.');
});

// ---------------------------------------------------------------------------
// Comprehensive property test over arbitrary register mutations (every field,
// chains, generations, ref hijacks, rollbacks, deletes, assets, foreign docs).
// ---------------------------------------------------------------------------

const genA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const genB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const genC = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const reviewA = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const sceneId = source.scenes[0].id;

type Mutation =
  | { kind: 'shotField'; targetDoc: string; shotIdx: 0 | 1 | 2; field: string; value: Scalar; sameKeyChain?: Scalar }
  | { kind: 'refField'; targetDoc: string; refIdx: 0 | 1 | 2; field: string; value: Scalar; sameKeyChain?: Scalar }
  | { kind: 'imageField'; targetDoc: string; imgIdx: 0 | 1; field: string; value: Scalar; sameKeyChain?: Scalar }
  | { kind: 'reviewField'; targetDoc: string; field: string; value: Scalar }
  | { kind: 'deleteKey'; map: ProductionMap; index: number };

const shotFieldArb = fc.oneof(
  fc.constant(['exists', true] as const),
  fc.constant(['exists', false] as const),
  fc.constant(['deleted', true] as const),
  fc.constant(['deleted', false] as const),
  fc.constant(['title', 'Renamed shot'] as const),
  fc.constant(['sourceSceneId', sceneId] as const),
  fc.constantFrom<string>(genA, genB, genC).map(g => ['anchorGeneration', g] as const),
  fc.constantFrom<string>('a0', 'a1', 'a2').map(p => ['position', p] as const),
  fc.constantFrom<string | null>(null, reviewA).map(r => ['reviewId', r] as const),
  fc.constantFrom(...presets.size).map(v => ['size', v] as const),
  fc.constantFrom(...presets.angle).map(v => ['angle', v] as const),
  fc.constantFrom(...presets.movement).map(v => ['movement', v] as const),
  fc.constantFrom(...equipment).map(f => [f, 'Steadicam'] as const),
  fc.constantFrom<number | null>(null, 35, 85).map(v => ['lensMm', v] as const),
  fc.constantFrom<number | null>(null, 0, 45).map(v => ['estimatedMinutes', v] as const),
);

const refFieldArb = (shotIds: readonly string[]) => fc.oneof(
  fc.constant(['exists', true] as const),
  fc.constant(['exists', false] as const),
  fc.constant(['deleted', true] as const),
  fc.constant(['deleted', false] as const),
  fc.constantFrom(...shotIds).map(id => ['shotId', id] as const),
  fc.constantFrom(genA, genB, genC).map(g => ['generation', g] as const),
  fc.constantFrom(freeLine, lockedLine, thirdLine).map(l => ['lineId', l] as const),
  fc.constantFrom('a0', 'a1', 'a2').map(p => ['position', p] as const),
);

const imageFieldArb = (shotIds: readonly string[]) => fc.oneof(
  fc.constant(['exists', true] as const),
  fc.constant(['deleted', true] as const),
  fc.constantFrom(...shotIds).map(id => ['shotId', id] as const),
  fc.constantFrom('a0', 'a1').map(p => ['position', p] as const),
  fc.constantFrom(ownedAsset, foreignAsset).map(a => ['assetId', a] as const),
);

const reviewFieldArb = (shotIds: readonly string[]) => fc.oneof(
  fc.constant(['exists', true] as const),
  fc.constant(['complete', true] as const),
  fc.constantFrom(...shotIds).map(id => ['shotId', id] as const),
  fc.constantFrom(genA, genB, genC).map(g => ['anchorGeneration', g] as const),
  fc.constant(['scene.present', true] as const),
  fc.constant(['scene.omitted', false] as const),
  fc.constant(['scene.number', '1'] as const),
  fc.constant(['scene.heading', 'INT. ROOM - DAY'] as const),
  fc.constant(['scene.hash', 'abc'] as const),
);

function oracleBindings(doc: Y.Doc): Set<string> {
  const out = new Set<string>();
  for (const shot of projectShots(doc, docId, source).shots) {
    for (const ref of shot.refs) {
      if (ref.lineId === lockedLine) out.add(makeKey([shot.id, ref.lineId, String(shot.incomplete)]));
    }
  }
  return out;
}

function oracleRefSnapshot(doc: Y.Doc): Map<string, string> {
  const refs = readRegisters(doc, docId).data.get('shotRefFields')!;
  const out = new Map<string, string>();
  for (const [id, fields] of refs) {
    if (fields.get('lineId') === lockedLine) {
      out.set(id, JSON.stringify([...fields.entries()].sort()));
    }
  }
  return out;
}

test('property: arbitrary register mutations over every field, chains and generations never bypass locks, assets or doc scope', () => {
  const runGuard = makeGuard();
  const shotIds = ['shot-locked', 'shot-relinked', 'shot-free'] as const;
  const refIds = ['ref-locked-active', 'ref-locked-oldgen', 'ref-free'] as const;
  const imgIds = ['img-0', 'img-1'] as const;

  const mutationArb: fc.Arbitrary<Mutation> = fc.oneof(
    fc.record({
      kind: fc.constant('shotField' as const),
      targetDoc: fc.constantFrom(docId, docId, docId, foreignDocId),
      shotIdx: fc.constantFrom<0 | 1 | 2>(0, 1, 2),
      pair: shotFieldArb,
      chain: fc.boolean(),
    }).map(({ kind, targetDoc, shotIdx, pair, chain }) => ({
      kind, targetDoc, shotIdx, field: pair[0], value: pair[1],
      sameKeyChain: chain ? pair[1] : undefined,
    })),
    fc.record({
      kind: fc.constant('refField' as const),
      targetDoc: fc.constantFrom(docId, docId, docId, foreignDocId),
      refIdx: fc.constantFrom<0 | 1 | 2>(0, 1, 2),
      pair: refFieldArb(shotIds),
      chain: fc.boolean(),
    }).map(({ kind, targetDoc, refIdx, pair, chain }) => ({
      kind, targetDoc, refIdx, field: pair[0], value: pair[1],
      sameKeyChain: chain ? (pair[0] === 'lineId' ? freeLine : pair[1]) : undefined,
    })),
    fc.record({
      kind: fc.constant('imageField' as const),
      targetDoc: fc.constantFrom(docId, docId, foreignDocId),
      imgIdx: fc.constantFrom<0 | 1>(0, 1),
      pair: imageFieldArb(shotIds),
      chain: fc.boolean(),
    }).map(({ kind, targetDoc, imgIdx, pair, chain }) => ({
      kind, targetDoc, imgIdx, field: pair[0], value: pair[1],
      sameKeyChain: chain ? (pair[0] === 'assetId' ? ownedAsset : pair[1]) : undefined,
    })),
    fc.record({
      kind: fc.constant('reviewField' as const),
      targetDoc: fc.constantFrom(docId, docId, foreignDocId),
      pair: reviewFieldArb(shotIds),
    }).map(({ kind, targetDoc, pair }) => ({
      kind, targetDoc, field: pair[0], value: pair[1],
    })),
    fc.record({
      kind: fc.constant('deleteKey' as const),
      map: fc.constantFrom<ProductionMap>('shotFields', 'shotRefFields', 'shotImageFields', 'productionReviews'),
      index: fc.integer({ min: 0, max: 20 }),
    }),
  );

  fc.assert(
    fc.property(
      fc.constantFrom<'lock-holder' | 'another-editor'>('lock-holder', 'another-editor'),
      fc.boolean(), // gc
      fc.array(mutationArb, { minLength: 1, maxLength: 8 }),
      (userId, gc, mutations) => {
        // Seed a realistic server state with:
        // - shot-locked (genA) covering lockedLine via ref-locked-active
        // - shot-relinked (currently genB -> thirdLine via ref-free, previously genA -> lockedLine via ref-locked-oldgen)
        // - shot-free (genC) covering freeLine
        const server = new Y.Doc();
        writeFields(server, docId, [
          ['shotFields', shotIds[0], 'exists', true],
          ['shotFields', shotIds[0], 'title', 'Locked shot'],
          ['shotFields', shotIds[0], 'sourceSceneId', sceneId],
          ['shotFields', shotIds[0], 'anchorGeneration', genA],
          ['shotFields', shotIds[0], 'position', 'a0'],
          ['shotRefFields', refIds[0], 'exists', true],
          ['shotRefFields', refIds[0], 'shotId', shotIds[0]],
          ['shotRefFields', refIds[0], 'generation', genA],
          ['shotRefFields', refIds[0], 'lineId', lockedLine],
          ['shotRefFields', refIds[0], 'position', 'a0'],

          ['shotFields', shotIds[1], 'exists', true],
          ['shotFields', shotIds[1], 'title', 'Relinked shot'],
          ['shotFields', shotIds[1], 'sourceSceneId', sceneId],
          ['shotFields', shotIds[1], 'anchorGeneration', genB],
          ['shotFields', shotIds[1], 'position', 'a1'],
          ['shotRefFields', refIds[1], 'exists', true],
          ['shotRefFields', refIds[1], 'shotId', shotIds[1]],
          ['shotRefFields', refIds[1], 'generation', genA],
          ['shotRefFields', refIds[1], 'lineId', lockedLine],
          ['shotRefFields', refIds[1], 'position', 'a0'],
          ['shotRefFields', refIds[2], 'exists', true],
          ['shotRefFields', refIds[2], 'shotId', shotIds[1]],
          ['shotRefFields', refIds[2], 'generation', genB],
          ['shotRefFields', refIds[2], 'lineId', thirdLine],
          ['shotRefFields', refIds[2], 'position', 'a0'],

          ['shotFields', shotIds[2], 'exists', true],
          ['shotFields', shotIds[2], 'title', 'Free shot'],
          ['shotFields', shotIds[2], 'sourceSceneId', sceneId],
          ['shotFields', shotIds[2], 'anchorGeneration', genC],
          ['shotFields', shotIds[2], 'position', 'a2'],
          ['shotImageFields', imgIds[0], 'exists', true],
          ['shotImageFields', imgIds[0], 'shotId', shotIds[2]],
          ['shotImageFields', imgIds[0], 'assetId', ownedAsset],
          ['shotImageFields', imgIds[0], 'position', 'a0'],
        ]);

        const client = new Y.Doc({ gc });
        Y.applyUpdate(client, Y.encodeStateAsUpdate(server));

        let clock = Date.now() + 10_000;
        let wroteForeignDoc = false;
        let wroteForeignAsset = false;
        let wroteLockedLineEntry = false;

        client.transact(() => {
          for (const m of mutations) {
            clock++;
            if (m.kind === 'deleteKey') {
              const map = client.getMap(m.map);
              const keys = [...map.keys()].sort();
              if (keys.length) map.delete(keys[m.index % keys.length]);
              continue;
            }
            const op = `op-${clock}`;
            if (m.kind === 'shotField') {
              const k = makeKey([m.targetDoc, shotIds[m.shotIdx], m.field, op]);
              if (m.sameKeyChain !== undefined) client.getMap('shotFields').set(k, { v: m.sameKeyChain, t: [clock, 0], w: userId });
              client.getMap('shotFields').set(k, { v: m.value, t: [clock, 1], w: userId });
              if (m.targetDoc === foreignDocId) wroteForeignDoc = true;
            } else if (m.kind === 'refField') {
              const k = makeKey([m.targetDoc, refIds[m.refIdx], m.field, op]);
              if (m.sameKeyChain !== undefined) client.getMap('shotRefFields').set(k, { v: m.sameKeyChain, t: [clock, 0], w: userId });
              client.getMap('shotRefFields').set(k, { v: m.value, t: [clock, 1], w: userId });
              if (m.targetDoc === foreignDocId) wroteForeignDoc = true;
              if (m.targetDoc === docId && m.field === 'lineId' && m.value === lockedLine) wroteLockedLineEntry = true;
            } else if (m.kind === 'imageField') {
              const k = makeKey([m.targetDoc, imgIds[m.imgIdx], m.field, op]);
              if (m.sameKeyChain !== undefined) client.getMap('shotImageFields').set(k, { v: m.sameKeyChain, t: [clock, 0], w: userId });
              client.getMap('shotImageFields').set(k, { v: m.value, t: [clock, 1], w: userId });
              if (m.targetDoc === foreignDocId) wroteForeignDoc = true;
              if (m.targetDoc === docId && m.field === 'assetId' && m.value === foreignAsset) wroteForeignAsset = true;
            } else {
              const k = makeKey([m.targetDoc, reviewA, m.field, op]);
              client.getMap('productionReviews').set(k, { v: m.value, t: [clock, 1], w: userId });
              if (m.targetDoc === foreignDocId) wroteForeignDoc = true;
            }
          }
        });

        const update = Y.encodeStateAsUpdate(client, Y.encodeStateVector(server));
        const structs = Y.decodeUpdate(update).structs;

        // Compute expected resulting-state oracle.
        const beforeBindings = oracleBindings(server);
        const afterBindings = oracleBindings(client);
        const bindingsChanged = beforeBindings.size !== afterBindings.size ||
          [...afterBindings].some(b => !beforeBindings.has(b));

        const beforeLockedRefs = oracleRefSnapshot(server);
        const afterLockedRefs = oracleRefSnapshot(client);
        const lockedRefsChanged = beforeLockedRefs.size !== afterLockedRefs.size ||
          [...afterLockedRefs].some(([id, snap]) => beforeLockedRefs.get(id) !== snap);

        // Also check if a deleteKey wiped the only foreignDoc write before transaction ended.
        const afterHasForeignDoc = wroteForeignDoc && ['shotFields', 'shotRefFields', 'shotImageFields', 'productionReviews']
          .some(m => [...client.getMap(m).keys()].some(k => k.startsWith(JSON.stringify([foreignDocId]).slice(0, -1))));
        const afterHasForeignAsset = wroteForeignAsset && [...client.getMap('shotImageFields').entries()]
          .some(([, raw]) => (raw as { v?: unknown })?.v === foreignAsset);
        const afterHasLockedLineWrite = wroteLockedLineEntry && [...client.getMap('shotRefFields').entries()]
          .some(([k, raw]) => !server.getMap('shotRefFields').has(k) && (raw as { v?: unknown })?.v === lockedLine);

        const lockViolated = userId !== 'lock-holder' && (bindingsChanged || lockedRefsChanged || afterHasLockedLineWrite);
        const shouldReject = afterHasForeignDoc || afterHasForeignAsset || lockViolated;

        const call = () => runGuard({ name: 'project:p1', userId, document: server, structs, update });
        if (shouldReject) {
          expect(call).toThrow();
        } else {
          expect(call).not.toThrow();
        }
        server.destroy();
        client.destroy();
      },
    ),
    { numRuns: runs },
  );
});
