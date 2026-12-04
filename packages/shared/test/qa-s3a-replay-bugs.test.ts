import * as Y from 'yjs';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  applyOfflineReplay,
  extractOfflineReplay,
  mkLine,
  type DirtyTargets,
  type ScriptDoc,
} from '@inkwell/shared/kernel';
import {
  addManualItem,
  createElement,
  patchElement,
  readElementRecords,
  readSceneRecords,
  removeManualItem,
  sceneNoteText,
  setSceneNotes,
} from '@inkwell/shared/modules/breakdown';
import { anchorShot, productionText, shotSources } from '@inkwell/shared/modules/shot-list';
import { installSharedModules } from '@inkwell/shared/modules';

installSharedModules();

function trackDirty(doc: Y.Doc): () => DirtyTargets {
  const maps = new Map<string, Set<string>>();
  const texts = new Set<string>();
  doc.on('afterTransaction', (tr: Y.Transaction) => {
    if (tr.origin === 'remote' || !tr.changed.size) return;
    for (const [type, subs] of tr.changed) {
      let top = type as Y.AbstractType<unknown>;
      while (top._item?.parent instanceof Y.AbstractType) top = top._item.parent as Y.AbstractType<unknown>;
      let rootName: string | undefined;
      for (const [name, root] of doc.share) {
        if (root === top) { rootName = name; break; }
      }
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

function makeScript(title: string, scenes: { id: string; heading: string; lines: { id: string; text: string }[] }[]): ScriptDoc {
  const blocks: ScriptDoc['blocks'] = [];
  for (const s of scenes) {
    // builder: pass required id to mkLine and required template to ScriptMeta for strict tsc.
    blocks.push(mkLine('scene', s.heading, s.id));
    for (const l of s.lines) blocks.push(mkLine('action', l.text, l.id));
  }
  return { meta: { template: 'feature', titlePage: { title } }, blocks };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('qa-s3a: selective replay bug reproductions', () => {
  test('BUG: applyOfflineReplay deletes a strictly newer online Breakdown elementFields edit on the same writer key', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_001_000);

    const server = new Y.Doc();
    server.clientID = 200;
    const elemId = createElement(server, 'Props', 'Brass compass');
    patchElement(server, elemId, { category: 'Props', name: 'Brass compass' }, { status: 'Initial' });

    // Peer syncs G0 from server, then goes offline.
    const peer = new Y.Doc();
    peer.clientID = 100;
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(server), 'remote');
    const snapshotDirty = trackDirty(peer);

    // At t=2s offline, peer updates status (deletes clientID=200 key and writes clientID=100 key).
    vi.setSystemTime(1_700_000_002_000);
    patchElement(peer, elemId, { category: 'Props', name: 'Brass compass' }, { status: 'Offline older' });

    // At t=3s online (strictly newer!), server clientID=200 updates status under the same writer key.
    vi.setSystemTime(1_700_000_003_000);
    patchElement(server, elemId, { category: 'Props', name: 'Brass compass' }, { status: 'Online newer' });

    // Control: normal Yjs merge without script A replacement preserves the newer online write.
    const yjsControl = new Y.Doc();
    Y.applyUpdate(yjsControl, Y.encodeStateAsUpdate(server));
    Y.applyUpdate(yjsControl, Y.encodeStateAsUpdate(peer));
    const controlRecord = Object.values(readElementRecords(yjsControl)).find(r => r.name === 'Brass compass');
    expect(controlRecord?.status).toBe('Online newer');

    // Now an unrelated script A is restored, so peer replays its dirty edits onto fresh G1.
    const { replay, dropped } = extractOfflineReplay(peer, snapshotDirty(), ['script-a']);
    expect(dropped).toBe(false);
    const replayed = new Y.Doc();
    Y.applyUpdate(replayed, Y.encodeStateAsUpdate(server));
    applyOfflineReplay(replayed, replay);

    // Newer online edit must NOT be destroyed by an older offline edit's map.delete!
    const replayedRecord = Object.values(readElementRecords(replayed)).find(r => r.name === 'Brass compass');
    expect(replayedRecord?.status).toBe('Online newer');
  });

  test('BUG: applyOfflineReplay overwrites concurrent online edits to shotNotes and Breakdown bdnote Y.Text', () => {
    const docA = 'script-a';
    const docB = 'script-b';
    const scriptB = makeScript('Second', [{ id: 'sc-b1', heading: 'INT. LAB - NIGHT', lines: [{ id: 'ln-b1', text: 'Spark flies.' }] }]);
    const sourceB = shotSources(scriptB);

    const server = new Y.Doc();
    const shotB = anchorShot(server, docB, sourceB, ['ln-b1'], () => false, { title: 'B master' });
    productionText(server, 'shotNotes', docB, shotB)!.insert(0, 'Base note.');
    setSceneNotes(server, docB, 'sc-b1', 'Base breakdown note.');

    const peer = new Y.Doc();
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(server), 'remote');
    const snapshotDirty = trackDirty(peer);

    // Peer offline appends to both Y.Text notes on script B.
    const peerShotNotes = productionText(peer, 'shotNotes', docB, shotB)!;
    peerShotNotes.insert(peerShotNotes.length, ' Offline suffix.');
    const peerBdNote = sceneNoteText(peer, docB, 'sc-b1');
    peerBdNote.insert(peerBdNote.length, ' Offline breakdown suffix.');

    // Online user concurrently prepends to both Y.Text notes on script B.
    productionText(server, 'shotNotes', docB, shotB)!.insert(0, 'Online prefix: ');
    sceneNoteText(server, docB, 'sc-b1').insert(0, 'Online bd prefix: ');

    // Control: normal Yjs CRDT merge preserves both edits on both Y.Text roots.
    const yjsControl = new Y.Doc();
    Y.applyUpdate(yjsControl, Y.encodeStateAsUpdate(server));
    Y.applyUpdate(yjsControl, Y.encodeStateAsUpdate(peer));
    expect(productionText(yjsControl, 'shotNotes', docB, shotB)!.toString()).toContain('Online prefix:');
    expect(productionText(yjsControl, 'shotNotes', docB, shotB)!.toString()).toContain('Offline suffix.');
    expect(sceneNoteText(yjsControl, docB, 'sc-b1').toString()).toContain('Online bd prefix:');
    expect(sceneNoteText(yjsControl, docB, 'sc-b1').toString()).toContain('Offline breakdown suffix.');

    // Unrelated script A is restored. Peer replays onto G1.
    const { replay, dropped } = extractOfflineReplay(peer, snapshotDirty(), [docA]);
    expect(dropped).toBe(false);
    const replayed = new Y.Doc();
    Y.applyUpdate(replayed, Y.encodeStateAsUpdate(server));
    applyOfflineReplay(replayed, replay);

    // Both online and offline edits to script B's Y.Text notes should survive.
    const finalShotNotes = productionText(replayed, 'shotNotes', docB, shotB)!.toString();
    const finalBdNotes = sceneNoteText(replayed, docB, 'sc-b1').toString();
    expect(finalShotNotes).toContain('Online prefix:');
    expect(finalShotNotes).toContain('Offline suffix.');
    expect(finalBdNotes).toContain('Online bd prefix:');
    expect(finalBdNotes).toContain('Offline breakdown suffix.');
  });

  test('BUG: applyOfflineReplay offline removal deletes a later online re-addition of a Breakdown scene item', () => {
    const docA = 'script-a';
    const docB = 'script-b';

    const server = new Y.Doc();
    server.clientID = 200;
    const elemId = createElement(server, 'Props', 'Lantern');
    addManualItem(server, docB, 'sc-b1', { category: 'Props', name: 'Lantern', elementId: elemId });

    const peer = new Y.Doc();
    peer.clientID = 100;
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(server), 'remote');
    const snapshotDirty = trackDirty(peer);

    // Peer offline removes Lantern from script B scene 1 (observed G0 item).
    removeManualItem(peer, docB, 'sc-b1', elemId);

    // Online user removes and re-adds Lantern (new Yjs item on server, not observed by peer).
    removeManualItem(server, docB, 'sc-b1', elemId);
    addManualItem(server, docB, 'sc-b1', { category: 'Props', name: 'Lantern', elementId: elemId });

    // Control: normal Yjs merge keeps the server's newer re-addition (peer only deleted the G0 item).
    const yjsControl = new Y.Doc();
    Y.applyUpdate(yjsControl, Y.encodeStateAsUpdate(server));
    Y.applyUpdate(yjsControl, Y.encodeStateAsUpdate(peer));
    expect(readSceneRecords(yjsControl, docB)['sc-b1']?.items.some(i => i.name === 'Lantern')).toBe(true);

    // Unrelated script A is restored -> peer replays onto G1.
    const { replay } = extractOfflineReplay(peer, snapshotDirty(), [docA]);
    const replayed = new Y.Doc();
    Y.applyUpdate(replayed, Y.encodeStateAsUpdate(server));
    applyOfflineReplay(replayed, replay);

    expect(readSceneRecords(replayed, docB)['sc-b1']?.items.some(i => i.name === 'Lantern')).toBe(true);
  });
});
