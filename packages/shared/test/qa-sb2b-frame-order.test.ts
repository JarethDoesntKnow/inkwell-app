import { expect, test } from 'vitest';
import * as Y from 'yjs';
import { anchorShot, productionText, readRegisters, shotSources, writeFields } from '@inkwell/shared/modules/shot-list';
import { createFrame, duplicateFrame, moveFrame, projectStoryboard, reorderFrames, setFrameAsset } from '@inkwell/shared/modules/storyboard';
import { parseFountain } from '@inkwell/shared/modules/transfer';

test('SB3: concurrent duplicates get distinct positions in a tight, valid gap', () => {
  const first = new Y.Doc();
  const second = new Y.Doc();
  try {
    const docId = 'script';
    const source = shotSources(parseFountain('INT. ROOM - DAY\n\nFirst beat.'));
    const shot = anchorShot(first, docId, source, [...source.printable.keys()], () => false, { title: 'Master' });
    const original = createFrame(first, docId, shot);
    const next = createFrame(first, docId, shot);
    const prefix = 'a0' + '0'.repeat(249);
    writeFields(first, docId, [
      ['frameFields', original, 'position', prefix + '1'],
      ['frameFields', next, 'position', prefix + '3'],
    ]);
    Y.applyUpdate(second, Y.encodeStateAsUpdate(first));
    const base = Y.encodeStateVector(first);

    const duplicateA = duplicateFrame(first, docId, original);
    const duplicateB = duplicateFrame(second, docId, original);
    const firstUpdate = Y.encodeStateAsUpdate(first, base);
    Y.applyUpdate(first, Y.encodeStateAsUpdate(second, base));
    Y.applyUpdate(second, firstUpdate);

    const order = (doc: Y.Doc) => projectStoryboard(doc, docId, source).active.map(frame => frame.id);
    expect(order(first)).toEqual(order(second));
    expect(new Set(order(first))).toEqual(new Set([original, next, duplicateA, duplicateB]));
    const frames = readRegisters(first, docId, ['frameFields']).data.get('frameFields')!;
    expect(frames.get(duplicateA)?.get('position')).not.toBe(frames.get(duplicateB)?.get('position'));
  } finally {
    first.destroy();
    second.destroy();
  }
});

test('SB1 / SB2 / SB3: concurrent moves to different shots converge to one group and offline edits merge cleanly', () => {
  const docA = new Y.Doc();
  const docB = new Y.Doc();
  const docC = new Y.Doc();
  const docId = 'script';
  const source = shotSources(parseFountain('INT. ROOM - DAY\n\nBeat one.\n\nBeat two.'));
  const [, line1, line2] = [...source.printable.keys()];
  const asset1 = crypto.randomUUID();
  const asset2 = crypto.randomUUID();

  try {
    const shot1 = anchorShot(docA, docId, source, [line1], () => false, { title: 'Shot 1' });
    const shot2 = anchorShot(docA, docId, source, [line2], () => false, { title: 'Shot 2' });
    const sharedFrame = createFrame(docA, docId, shot1, { assetId: asset1, caption: 'Base' });
    const init = Y.encodeStateAsUpdate(docA);
    Y.applyUpdate(docB, init);
    Y.applyUpdate(docC, init);
    const base = Y.encodeStateVector(docA);

    moveFrame(docA, docId, sharedFrame, shot2, null, null);
    productionText(docA, 'frameCaption', docId, sharedFrame)!.insert(4, ' +A');
    const frameB = createFrame(docB, docId, shot1, { caption: 'Peer B frame' });
    setFrameAsset(docB, docId, sharedFrame, asset2);
    const frameC = createFrame(docC, docId, shot2, { caption: 'Peer C frame' });
    productionText(docC, 'frameAlt', docId, sharedFrame)!.insert(0, 'Wide establishing angle');

    const uA = Y.encodeStateAsUpdate(docA, base);
    const uB = Y.encodeStateAsUpdate(docB, base);
    const uC = Y.encodeStateAsUpdate(docC, base);

    for (const [doc, updates] of [
      [docA, [uB, uC]],
      [docB, [uC, uA]],
      [docC, [uA, uB]],
    ] as const) {
      for (const u of updates) Y.applyUpdate(doc, u);
    }

    const snap = (doc: Y.Doc) => projectStoryboard(doc, docId, source);
    const [pA, pB, pC] = [snap(docA), snap(docB), snap(docC)];
    const ids = (p: ReturnType<typeof snap>) => p.groups.map(g => [g.shot.id, g.frames.map(f => f.id)]);
    expect(ids(pA)).toEqual(ids(pB));
    expect(ids(pB)).toEqual(ids(pC));

    const allActive = pA.active.map(f => f.id);
    expect(allActive).toHaveLength(3);
    expect(new Set(allActive)).toEqual(new Set([sharedFrame, frameB, frameC]));

    const merged = pA.active.find(f => f.id === sharedFrame)!;
    expect(merged.caption).toBe('Base +A');
    expect(merged.alt).toBe('Wide establishing angle');
    expect(merged.assetId).toBe(asset2);

    const collidingShot = merged.shotId;
    const f1 = createFrame(docA, docId, collidingShot);
    const f2 = createFrame(docA, docId, collidingShot);
    writeFields(docA, docId, [
      ['frameFields', f1, 'position', 'a5'],
      ['frameFields', f2, 'position', 'a5'],
    ]);
    const before = snap(docA).groups.find(g => g.shot.id === collidingShot)!.frames;
    const lastFrame = before[before.length - 1];
    reorderFrames(docA, docId, lastFrame.id, collidingShot, 0);
    const after = snap(docA).groups.find(g => g.shot.id === collidingShot)!.frames;
    expect(after[0].id).toBe(lastFrame.id);
    expect(new Set(after.map(f => f.id))).toEqual(new Set(before.map(f => f.id)));
  } finally {
    docA.destroy();
    docB.destroy();
    docC.destroy();
  }
});
