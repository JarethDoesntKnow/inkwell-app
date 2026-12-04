import { expect, test } from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import {
  applyOfflineReplay,
  extractOfflineReplay,
  filterOfflineReplay,
  type DirtyTargets,
} from '@inkwell/shared/kernel';
import {
  addManualItem,
  createElement,
  patchElement,
  readElementRecords,
  readSceneRecords,
  removeManualItem,
  sceneNoteText,
} from '@inkwell/shared/modules/breakdown';
import {
  anchorShot,
  productionText,
  projectShots,
  shotSources,
  writeFields,
} from '@inkwell/shared/modules/shot-list';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { installSharedModules } from '@inkwell/shared/modules';

installSharedModules();

const runs = Number(process.env.FUZZ_RUNS) || 120;

const docA = 'script-a';
const docB = 'script-b';
const docC = 'script-c';

const scriptA = parseFountain('INT. A - DAY\n\nAlpha line.');
const scriptB = parseFountain('INT. B - DAY\n\nBravo line one.\n\nBravo line two.');
const scriptC = parseFountain('INT. C - DAY\n\nCharlie line.');
const sourceA = shotSources(scriptA);
const sourceB = shotSources(scriptB);
const sourceC = shotSources(scriptC);
const [, lineA] = [...sourceA.printable.keys()];
const [sceneB, lineB1, lineB2] = [...sourceB.printable.keys()];
const [, lineC] = [...sourceC.printable.keys()];

function trackDirty(doc: Y.Doc): () => DirtyTargets {
  const maps = new Map<string, Set<string>>();
  const texts = new Set<string>();
  doc.on('afterTransaction', (tr: Y.Transaction) => {
    if (tr.origin === 'remote' || !tr.changed.size) return;
    for (const [type, subs] of tr.changed) {
      let top = type as Y.AbstractType<unknown>;
      while (top._item?.parent instanceof Y.AbstractType) top = top._item.parent as Y.AbstractType<unknown>;
      let rootName: string | undefined;
      for (const [name, root] of doc.share) if (root === top) { rootName = name; break; }
      if (!rootName) continue;
      if (top instanceof Y.Map) {
        let set = maps.get(rootName);
        for (const sub of subs) {
          if (typeof sub !== 'string') continue;
          if (!set) maps.set(rootName, set = new Set());
          set.add(sub);
        }
      } else {
        texts.add(rootName);
      }
    }
  });
  return () => ({
    maps: Object.fromEntries([...maps.entries()].map(([k, v]) => [k, [...v]])),
    texts: [...texts],
  });
}

type Op =
  | { kind: 'shotTitle'; scope: 'A' | 'B'; value: string }
  | { kind: 'shotNoteInsert'; scope: 'A' | 'B'; pos: 'start' | 'end'; text: string }
  | { kind: 'shotNoteDelete'; scope: 'A' | 'B'; count: number }
  | { kind: 'bdNoteInsert'; scope: 'A' | 'B'; pos: 'start' | 'end'; text: string }
  | { kind: 'bdNoteDelete'; scope: 'A' | 'B'; count: number }
  | { kind: 'elemStatus'; status: string }
  | { kind: 'removeItem' }
  | { kind: 'addItem' }
  | { kind: 'newShotB'; title: string };

const opArb: fc.Arbitrary<Op> = fc.oneof(
  fc.record({ kind: fc.constant('shotTitle' as const), scope: fc.constantFrom<'A' | 'B'>('A', 'B'), value: fc.string({ minLength: 1, maxLength: 20 }) }),
  fc.record({ kind: fc.constant('shotNoteInsert' as const), scope: fc.constantFrom<'A' | 'B'>('A', 'B'), pos: fc.constantFrom<'start' | 'end'>('start', 'end'), text: fc.string({ minLength: 1, maxLength: 12 }) }),
  fc.record({ kind: fc.constant('shotNoteDelete' as const), scope: fc.constantFrom<'A' | 'B'>('A', 'B'), count: fc.integer({ min: 1, max: 5 }) }),
  fc.record({ kind: fc.constant('bdNoteInsert' as const), scope: fc.constantFrom<'A' | 'B'>('A', 'B'), pos: fc.constantFrom<'start' | 'end'>('start', 'end'), text: fc.string({ minLength: 1, maxLength: 12 }) }),
  fc.record({ kind: fc.constant('bdNoteDelete' as const), scope: fc.constantFrom<'A' | 'B'>('A', 'B'), count: fc.integer({ min: 1, max: 5 }) }),
  fc.record({ kind: fc.constant('elemStatus' as const), status: fc.constantFrom('Open', 'Sourced', 'Confirmed', 'On set') }),
  fc.constant({ kind: 'removeItem' as const }),
  fc.constant({ kind: 'addItem' as const }),
  fc.record({ kind: fc.constant('newShotB' as const), title: fc.string({ minLength: 1, maxLength: 16 }) }),
);

function applyOp(
  doc: Y.Doc,
  op: Op,
  ids: { shotA: string; shotB: string; elemId: string },
) {
  if (op.kind === 'shotTitle') {
    const scope = op.scope === 'A' ? docA : docB;
    const shotId = op.scope === 'A' ? ids.shotA : ids.shotB;
    writeFields(doc, scope, [['shotFields', shotId, 'title', op.value]]);
  } else if (op.kind === 'shotNoteInsert') {
    const scope = op.scope === 'A' ? docA : docB;
    const shotId = op.scope === 'A' ? ids.shotA : ids.shotB;
    const t = productionText(doc, 'shotNotes', scope, shotId)!;
    t.insert(op.pos === 'start' ? 0 : t.length, op.text);
  } else if (op.kind === 'shotNoteDelete') {
    const scope = op.scope === 'A' ? docA : docB;
    const shotId = op.scope === 'A' ? ids.shotA : ids.shotB;
    const t = productionText(doc, 'shotNotes', scope, shotId)!;
    const del = Math.min(op.count, t.length);
    if (del > 0) t.delete(0, del);
  } else if (op.kind === 'bdNoteInsert') {
    const scope = op.scope === 'A' ? docA : docB;
    const sc = op.scope === 'A' ? sourceA.scenes[0].id : sceneB;
    const t = sceneNoteText(doc, scope, sc);
    t.insert(op.pos === 'start' ? 0 : t.length, op.text);
  } else if (op.kind === 'bdNoteDelete') {
    const scope = op.scope === 'A' ? docA : docB;
    const sc = op.scope === 'A' ? sourceA.scenes[0].id : sceneB;
    const t = sceneNoteText(doc, scope, sc);
    const del = Math.min(op.count, t.length);
    if (del > 0) t.delete(0, del);
  } else if (op.kind === 'elemStatus') {
    patchElement(doc, ids.elemId, { category: 'Props', name: 'Compass' }, { status: op.status });
  } else if (op.kind === 'removeItem') {
    removeManualItem(doc, docB, sceneB, ids.elemId);
  } else if (op.kind === 'addItem') {
    addManualItem(doc, docB, sceneB, { category: 'Props', name: 'Compass', elementId: ids.elemId });
  } else if (op.kind === 'newShotB') {
    anchorShot(doc, docB, sourceB, [lineB2], () => false, { title: op.title });
  }
}

function snapshotUnaffected(doc: Y.Doc, ids: { shotB: string }) {
  return {
    shotsB: projectShots(doc, docB, sourceB).shots.map(s => ({
      id: s.id, title: s.title, notes: s.notes, refs: s.refs.map(r => r.lineId),
    })),
    shotsC: projectShots(doc, docC, sourceC).shots.map(s => ({ id: s.id, title: s.title })),
    shotNotesB: productionText(doc, 'shotNotes', docB, ids.shotB)!.toString(),
    bdNoteB: sceneNoteText(doc, docB, sceneB).toString(),
    scenesB: readSceneRecords(doc, docB),
    elements: readElementRecords(doc),
  };
}

function snapshotScopeA(doc: Y.Doc, ids: { shotA: string }) {
  return {
    shotsA: projectShots(doc, docA, sourceA).shots.map(s => ({
      id: s.id, title: s.title, notes: s.notes,
    })),
    shotNotesA: productionText(doc, 'shotNotes', docA, ids.shotA)!.toString(),
    bdNoteA: sceneNoteText(doc, docA, sourceA.scenes[0].id).toString(),
  };
}

test('S30 property: for unaffected scope, state after offline replay matches a plain Yjs merge exactly while restored scope stays deterministic', () => {
  fc.assert(
    fc.property(
      fc.boolean(), // peer gc
      fc.boolean(), // use sinceStateVector
      fc.boolean(), // chained replacement (also replace unused docC)
      fc.array(opArb, { minLength: 1, maxLength: 8 }),
      fc.array(opArb, { minLength: 1, maxLength: 8 }),
      (peerGc, useSinceSV, chainDocC, peerOps, onlineOps) => {
        const server = new Y.Doc();
        server.clientID = 200;
        const shotA = anchorShot(server, docA, sourceA, [lineA], () => false, { title: 'A base' });
        const shotB = anchorShot(server, docB, sourceB, [lineB1], () => false, { title: 'B base' });
        anchorShot(server, docC, sourceC, [lineC], () => false, { title: 'C base' });
        productionText(server, 'shotNotes', docA, shotA)!.insert(0, 'A-note');
        productionText(server, 'shotNotes', docB, shotB)!.insert(0, 'B-note');
        sceneNoteText(server, docA, sourceA.scenes[0].id).insert(0, 'A-bd');
        sceneNoteText(server, docB, sceneB).insert(0, 'B-bd');
        const elemId = createElement(server, 'Props', 'Compass');
        patchElement(server, elemId, { category: 'Props', name: 'Compass' }, { status: 'Initial' });
        addManualItem(server, docB, sceneB, { category: 'Props', name: 'Compass', elementId: elemId });

        const ids = { shotA, shotB, elemId };
        const baseState = Y.encodeStateAsUpdate(server);
        const baseSV = Y.encodeStateVector(server);

        const peer = new Y.Doc({ gc: peerGc });
        peer.clientID = 100;
        Y.applyUpdate(peer, baseState, 'remote');
        const snapshotDirty = trackDirty(peer);

        // Concurrent edits on peer (offline) and server (online).
        for (const op of peerOps) applyOp(peer, op, ids);
        for (const op of onlineOps) applyOp(server, op, ids);

        const expectedScopeA = snapshotScopeA(server, ids);

        // Plain Yjs merge control (reference oracle for unaffected scope).
        const plainMerge = new Y.Doc();
        Y.applyUpdate(plainMerge, Y.encodeStateAsUpdate(server));
        Y.applyUpdate(plainMerge, Y.encodeStateAsUpdate(peer));

        // Selective CRDT replay excluding docA (and optionally chained docC).
        const extracted = extractOfflineReplay(peer, snapshotDirty(), [docA], useSinceSV ? baseSV : undefined);
        const finalReplay = chainDocC ? filterOfflineReplay(extracted.replay, [docC]).replay : extracted.replay;

        // dropped must be true iff peer actually touched docA.
        const touchedA = peerOps.some(op => 'scope' in op && op.scope === 'A');
        expect(extracted.dropped).toBe(touchedA);

        const replayed = new Y.Doc();
        Y.applyUpdate(replayed, Y.encodeStateAsUpdate(server));
        applyOfflineReplay(replayed, finalReplay);
        // Second application (simulating reload before server ack) must be an exact idempotent no-op.
        const secondApplied = applyOfflineReplay(replayed, finalReplay);
        expect(secondApplied).toBe(false);
        expect(replayed.store.pendingStructs).toBeNull();
        expect(replayed.store.pendingDs).toBeNull();

        // 1. Unaffected scope MUST equal plain Yjs merge exactly.
        expect(snapshotUnaffected(replayed, ids)).toEqual(snapshotUnaffected(plainMerge, ids));

        // 2. Restored scope (docA) MUST remain untouched (server restore wins deterministically).
        expect(snapshotScopeA(replayed, ids)).toEqual(expectedScopeA);

        server.destroy();
        peer.destroy();
        plainMerge.destroy();
        replayed.destroy();
      },
    ),
    { numRuns: runs },
  );
});
