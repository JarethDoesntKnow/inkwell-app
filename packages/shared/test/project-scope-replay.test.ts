import { expect, test } from 'vitest';
import * as Y from 'yjs';
import {
  applyOfflineReplay,
  extractOfflineReplay,
  filterOfflineReplay,
  hasOfflineReplay,
  mergeOfflineReplays,
  projectEntryDocId,
  projectRootDocId,
  type DirtyTargets,
} from '@inkwell/shared/kernel';
import {
  addManualItem,
  createElement,
  patchElement,
  readElementRecords,
  readSceneRecords,
  setSceneNotes,
} from '@inkwell/shared/modules/breakdown';
import {
  anchorShot,
  productionText,
  projectShots,
  shotSources,
  writeFields,
} from '@inkwell/shared/modules/shot-list';
import { parseFountain } from '@inkwell/shared/modules/transfer';

function trackDirty(doc: Y.Doc) {
  const maps = new Map<string, Set<string>>();
  const texts = new Set<string>();
  doc.on('afterTransaction', (tr: Y.Transaction) => {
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
  return (): DirtyTargets => ({
    maps: Object.fromEntries([...maps.entries()].map(([root, set]) => [root, [...set]])),
    texts: [...texts],
  });
}

test('projectEntryDocId and projectRootDocId handle special IDs, importedShotIds, and project-wide maps', () => {
  expect(projectEntryDocId('shotFields', JSON.stringify(['doc|a%1', 's1', 'title', 'op1']))).toBe('doc|a%1');
  expect(projectEntryDocId('shotRefFields', JSON.stringify(['__proto__', 'r1', 'lineId', 'op1']))).toBe('__proto__');
  expect(projectEntryDocId('importedShotIds', JSON.stringify(['doc-a', 'src-a', 'shotFields', 's1']))).toBe('doc-a');
  expect(projectEntryDocId('breakdown', 'doc%7Ca%251|scene1|i|k1')).toBe('doc|a%1');
  expect(projectEntryDocId('removedSceneOrigins', JSON.stringify(['doc-a', 'scene1']))).toBe('doc-a');
  expect(projectEntryDocId('extensions', 'doc-a')).toBe('doc-a');
  expect(projectEntryDocId('elements', 'props:umbrella')).toBeNull();
  expect(projectEntryDocId('elementFields', 'props:umbrella|status|1')).toBeNull();
  expect(projectRootDocId('shotNotes:' + JSON.stringify(['doc-b', 's1']))).toBe('doc-b');
  expect(projectRootDocId('bdnote:doc%7Cb%252|scene1')).toBe('doc|b%2');
});

test('qa-s2a measurement table: offline script B shots and Breakdown edits survive script A restore, while script A offline edits are dropped', () => {
  const docA = 'script-a';
  const docB = 'script-b';
  const scriptA = parseFountain('INT. STUDIO - DAY\n\nDirector calls action.');
  const scriptB = parseFountain('INT. KITCHEN - NIGHT\n\nMaya grabs a red umbrella and her leather jacket.\n\nEXT. YARD - DAY\n\nThe dog barks at the gate.');
  const sourceA = shotSources(scriptA);
  const sourceB = shotSources(scriptB);
  const [, lineA] = [...sourceA.printable.keys()];
  const [sceneB1, lineB1, , lineB2] = [...sourceB.printable.keys()];

  // Initial synced project state on server.
  const server = new Y.Doc();
  const shotA = anchorShot(server, docA, sourceA, [lineA], () => false, { title: 'A master' });
  productionText(server, 'shotNotes', docA, shotA)?.insert(0, 'A server notes');
  const shotB = anchorShot(server, docB, sourceB, [lineB1], () => false, { title: 'B master' });
  productionText(server, 'shotNotes', docB, shotB)?.insert(0, 'B online notes');
  const umbrellaId = createElement(server, 'Props', 'Red umbrella');

  // Peer clones server state, goes offline, and edits script B (all project-doc rows of qa-s2a) + script A.
  const peer = new Y.Doc();
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(server));
  const snapshotDirty = trackDirty(peer);

  // Script B edits (must survive script A restore):
  writeFields(peer, docB, [['shotFields', shotB, 'title', 'B offline title'], ['shotFields', shotB, 'angle', 'low']]);
  const notesB = productionText(peer, 'shotNotes', docB, shotB)!;
  notesB.delete(0, notesB.length);
  notesB.insert(0, 'B offline notes');
  const newShotB = anchorShot(peer, docB, sourceB, [lineB2], () => false, { title: 'B offline shot' });
  createElement(peer, 'Wardrobe', 'Leather jacket');
  const smokeId = createElement(peer, 'Special FX', 'Smoke machine');
  addManualItem(peer, docB, sceneB1, { category: 'Special FX', name: 'Smoke machine', elementId: smokeId });
  setSceneNotes(peer, docB, sceneB1, 'B offline breakdown scene note');
  patchElement(peer, umbrellaId, { category: 'Props', name: 'Red umbrella' }, { status: 'Sourced' });

  // Script A offline edits (must be dropped on script A restore — S22):
  writeFields(peer, docA, [['shotFields', shotA, 'title', 'Stale A offline title']]);
  const notesA = productionText(peer, 'shotNotes', docA, shotA)!;
  notesA.delete(0, notesA.length);
  notesA.insert(0, 'Stale A offline notes');

  // Extract replay when script A is replaced.
  const { replay, dropped } = extractOfflineReplay(peer, snapshotDirty(), [docA]);
  expect(dropped).toBe(true);
  expect(hasOfflineReplay(replay)).toBe(true);

  // Fresh connection synced from restored server receives only the surviving replay.
  const next = new Y.Doc();
  Y.applyUpdate(next, Y.encodeStateAsUpdate(server));
  expect(applyOfflineReplay(next, replay)).toBe(true);
  // Applying the same replay twice (e.g. after reload before ack) is idempotent.
  expect(applyOfflineReplay(next, replay)).toBe(false);

  // Script A stays restored (S22).
  const shotsA = projectShots(next, docA, sourceA).shots;
  expect(shotsA).toHaveLength(1);
  expect(shotsA[0].title).toBe('A master');
  expect(shotsA[0].notes).toBe('A server notes');

  // Every script B and Breakdown project-doc edit survives.
  const shotsB = projectShots(next, docB, sourceB).shots;
  expect(shotsB.find(s => s.id === shotB)?.title).toBe('B offline title');
  expect(shotsB.find(s => s.id === shotB)?.angle).toBe('low');
  expect(shotsB.find(s => s.id === shotB)?.notes).toBe('B offline notes');
  expect(shotsB.find(s => s.id === newShotB)?.title).toBe('B offline shot');

  const records = Object.values(readElementRecords(next));
  expect(records.some(r => r.name === 'Leather jacket')).toBe(true);
  expect(records.some(r => r.name === 'Smoke machine')).toBe(true);
  expect(records.find(r => r.name === 'Red umbrella')?.status).toBe('Sourced');
  const scenesB = readSceneRecords(next, docB);
  expect(scenesB[sceneB1]?.items.some(i => i.name === 'Smoke machine')).toBe(true);
  expect(scenesB[sceneB1]?.notes).toBe('B offline breakdown scene note');
});

test('edits solely to script B report dropped=false when script A is replaced, and chained replacements filter carried replays', () => {
  const docA = 'script-a';
  const docB = 'script-b';
  const docC = 'script-c';
  const shotB = '11111111-1111-4111-8111-111111111111';
  const shotC = '22222222-2222-4222-8222-222222222222';
  const peer = new Y.Doc();
  const snapshotDirty = trackDirty(peer);
  writeFields(peer, docB, [['shotFields', shotB, 'title', 'Keep B']]);
  writeFields(peer, docC, [['shotFields', shotC, 'title', 'Keep C initially']]);
  productionText(peer, 'shotNotes', docC, shotC)?.insert(0, 'C note');

  const first = extractOfflineReplay(peer, snapshotDirty(), [docA]);
  expect(first.dropped).toBe(false);
  expect(hasOfflineReplay(first.replay)).toBe(true);

  // Before reconnect finishes, script C is also restored.
  const second = filterOfflineReplay(first.replay, [docC]);
  expect(second.dropped).toBe(true);
  expect(hasOfflineReplay(second.replay)).toBe(true);

  // Additional offline edit made on a second doc before reconnect.
  const later = new Y.Doc();
  const laterDirty = trackDirty(later);
  productionText(later, 'shotNotes', docB, shotB)?.insert(0, 'Late B note');
  const laterReplay = extractOfflineReplay(later, laterDirty(), [docC]).replay;

  const merged = mergeOfflineReplays(second.replay, laterReplay);
  const target = new Y.Doc();
  applyOfflineReplay(target, merged);
  expect(projectShots(target, docB, null).shots.find(s => s.id === shotB)?.title).toBe('Keep B');
  expect(productionText(target, 'shotNotes', docB, shotB)?.toString()).toBe('Late B note');
  expect(projectShots(target, docC, null).shots).toHaveLength(0);
  expect(productionText(target, 'shotNotes', docC, shotC)?.toString()).toBe('');
});
