import { describe, expect, test } from 'vitest';
import * as Y from 'yjs';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { anchorShot, productionText, shotSources, writeFields } from '@inkwell/shared/modules/shot-list';
import {
  createFrame,
  duplicateFrame,
  moveFrame,
  projectStoryboard,
  setFrameAsset,
  setFrameDeleted,
  setStoryboardTitle,
} from '@inkwell/shared/modules/storyboard';
import { applyFrameUpload } from '../src/modules/storyboard/attachment.js';
import { edit, history, textHistory } from '../src/modules/storyboard/history.js';

// builder: Structural history calls use the script ID expected by the view.
function syncPeers(...docs: Y.Doc[]) {
  for (let round = 0; round < 2; round++) {
    for (let i = 0; i < docs.length; i++) {
      const update = Y.encodeStateAsUpdate(docs[i]);
      for (let j = 0; j < docs.length; j++) {
        if (i !== j) Y.applyUpdate(docs[j], update, 'remote');
      }
    }
  }
}

function makeScript() {
  const script = parseFountain(
    'INT. STUDIO - DAY\n\nHero enters the room.\n\nHero sits down.\n\n' +
    'EXT. ALLEY - NIGHT\n\nRain pours on cobblestones.',
  );
  const src = shotSources(script);
  const headings = script.blocks.filter(b => b.kind === 'line' && b.type === 'scene');
  const linesFor = (sceneId: string) =>
    [...src.printable.entries()].filter(([, info]) => info.sceneId === sceneId).map(([id]) => id);
  return { script, src, headings, linesFor };
}

describe('SB1, SB2, SB3: Concurrent offline collaboration & deterministic convergence', () => {
  test('concurrent offline frame creation, caption/alt typing, image replacement, reorder, and cross-shot move converge cleanly', () => {
    const { src, headings, linesFor } = makeScript();
    const docId = 'script-collab-1';
    const peerA = new Y.Doc();
    const peerB = new Y.Doc();

    const shot1 = anchorShot(peerA, docId, src, [linesFor(headings[0].id)[1]], () => false, { title: 'Shot 1' });
    const shot2 = anchorShot(peerA, docId, src, [linesFor(headings[1].id)[1]], () => false, { title: 'Shot 2' });
    const assetOrig = crypto.randomUUID();
    const assetA = crypto.randomUUID();
    const assetB = crypto.randomUUID();
    const assetNewA = crypto.randomUUID();
    const assetNewB = crypto.randomUUID();

    const sharedFrame = createFrame(peerA, docId, shot1, { assetId: assetOrig, caption: 'Base: ', alt: 'Wide ' });
    const moveFrameId = createFrame(peerA, docId, shot1, { assetId: null, caption: 'Mover' });
    const anchorFrame = createFrame(peerA, docId, shot1, { assetId: null, caption: 'Anchor' });
    syncPeers(peerA, peerB);

    const posOf = (doc: Y.Doc, id: string) => projectStoryboard(doc, docId, src).frames.find(f => f.id === id)!.position;

    // Go offline: both peers edit independently.
    const createdByA = createFrame(peerA, docId, shot1, { assetId: assetNewA, caption: 'Offline A' });
    const createdByB = createFrame(peerB, docId, shot1, { assetId: assetNewB, caption: 'Offline B' });

    // Concurrent caption & alt typing on the same frame.
    const capA = productionText(peerA, 'frameCaption', docId, sharedFrame)!;
    const capB = productionText(peerB, 'frameCaption', docId, sharedFrame)!;
    capA.insert(capA.length, '[A edit]');
    capB.insert(capB.length, '[B edit]');

    const altA = productionText(peerA, 'frameAlt', docId, sharedFrame)!;
    const altB = productionText(peerB, 'frameAlt', docId, sharedFrame)!;
    altA.insert(altA.length, 'shot-A ');
    altB.insert(altB.length, 'shot-B ');

    // Concurrent image replacement on sharedFrame.
    setFrameAsset(peerA, docId, sharedFrame, assetA);
    setFrameAsset(peerB, docId, sharedFrame, assetB);

    // Concurrent reorder (Peer A moves moveFrameId before sharedFrame) vs cross-shot move (Peer B moves moveFrameId to shot2).
    moveFrame(peerA, docId, moveFrameId, shot1, null, posOf(peerA, sharedFrame));
    moveFrame(peerB, docId, moveFrameId, shot2, null, null);

    // Peer A also reorders anchorFrame after createdByA.
    moveFrame(peerA, docId, anchorFrame, shot1, posOf(peerA, createdByA), null);

    // Reconnect and sync.
    syncPeers(peerA, peerB);

    const projA = projectStoryboard(peerA, docId, src);
    const projB = projectStoryboard(peerB, docId, src);

    expect(projA.warnings).toBe(0);
    expect(projB.warnings).toBe(0);

    // Exact convergence of groups, frame order, labels, captions, alts, and assets.
    expect(projA.groups.map(g => ({
      shot: g.shot.id,
      frames: g.frames.map(f => ({ id: f.id, label: f.label, assetId: f.assetId, caption: f.caption, alt: f.alt })),
    }))).toEqual(projB.groups.map(g => ({
      shot: g.shot.id,
      frames: g.frames.map(f => ({ id: f.id, label: f.label, assetId: f.assetId, caption: f.caption, alt: f.alt })),
    })));

    // Neither offline-created frame is lost.
    const ids = new Set(projA.frames.map(f => f.id));
    expect(ids.has(createdByA)).toBe(true);
    expect(ids.has(createdByB)).toBe(true);
    expect(ids.has(sharedFrame)).toBe(true);
    expect(ids.has(moveFrameId)).toBe(true);
    expect(ids.has(anchorFrame)).toBe(true);

    // Both concurrent caption & alt edits survived via Y.Text CRDT.
    const mergedShared = projA.frames.find(f => f.id === sharedFrame)!;
    expect(mergedShared.caption).toContain('Base: ');
    expect(mergedShared.caption).toContain('[A edit]');
    expect(mergedShared.caption).toContain('[B edit]');
    expect(mergedShared.alt).toContain('shot-A');
    expect(mergedShared.alt).toContain('shot-B');
    expect([assetA, assetB]).toContain(mergedShared.assetId);

    // Cross-shot move converged cleanly to a single shot (no duplicate frame).
    const moverAppearances = projA.groups.flatMap(g => g.frames).filter(f => f.id === moveFrameId);
    expect(moverAppearances).toHaveLength(1);

    peerA.destroy();
    peerB.destroy();
  });
});

describe('SB10: Storyboard Undo/Redo alongside remote edits', () => {
  test('local structural undo preserves remote peer caption edit and caption undo is isolated from frame undo', () => {
    const { src, headings, linesFor } = makeScript();
    const docId = 'script-undo-1';
    const peerA = new Y.Doc();
    const peerB = new Y.Doc();

    const shot1 = anchorShot(peerA, docId, src, [linesFor(headings[0].id)[1]], () => false, { title: 'Shot 1' });
    const shot2 = anchorShot(peerA, docId, src, [linesFor(headings[1].id)[1]], () => false, { title: 'Shot 2' });
    let frameId = '';
    edit(peerA, docId, origin => {
      frameId = createFrame(peerA, docId, shot1, { assetId: null }, origin);
    });
    syncPeers(peerA, peerB);

    // Peer A moves frame to shot2; Peer B concurrently edits caption.
    edit(peerA, docId, origin => {
      moveFrame(peerA, docId, frameId, shot2, null, null, origin);
    });
    const capB = productionText(peerB, 'frameCaption', docId, frameId)!;
    capB.insert(0, 'Remote caption preserved');
    syncPeers(peerA, peerB);

    // Peer A edits board title, then undoes title and move.
    edit(peerA, docId, origin => setStoryboardTitle(peerA, docId, 'Custom Board', origin));
    expect(projectStoryboard(peerA, docId, src).title).toBe('Custom Board');
    history(peerA, docId).undo();
    expect(projectStoryboard(peerA, docId, src).title).toBe('');
    history(peerA, docId).undo();
    syncPeers(peerA, peerB);

    // Frame moved back to shot1, remote caption still intact!
    const afterUndo = projectStoryboard(peerA, docId, src);
    const frame = afterUndo.frames.find(f => f.id === frameId)!;
    expect(frame.shotId).toBe(shot1);
    expect(frame.caption).toBe('Remote caption preserved');

    // Redo restores move to shot2 while keeping remote caption.
    history(peerA, docId).redo();
    expect(projectStoryboard(peerA, docId, src).frames.find(f => f.id === frameId)!.shotId).toBe(shot2);

    // Focused caption undo via textHistory does NOT undo structural move.
    const capA = productionText(peerA, 'frameCaption', docId, frameId)!;
    const th = textHistory(capA);
    const textOrigin = Symbol('caption');
    th.addTrackedOrigin(textOrigin);
    peerA.transact(() => capA.insert(capA.length, ' + local'), textOrigin);
    th.removeTrackedOrigin(textOrigin);
    th.undo();
    expect(capA.toString()).toBe('Remote caption preserved');
    expect(projectStoryboard(peerA, docId, src).frames.find(f => f.id === frameId)!.shotId).toBe(shot2);

    peerA.destroy();
    peerB.destroy();
  });

  test('SB10: creator Undo after remote peer typed caption only must preserve remote caption in Recovery (not silently lose it)', () => {
    const { src, headings, linesFor } = makeScript();
    const docId = 'script-undo-cap-loss';
    const peerA = new Y.Doc();
    const peerB = new Y.Doc();

    const shot1 = anchorShot(peerA, docId, src, [linesFor(headings[0].id)[1]], () => false, { title: 'Shot 1' });
    let frameId = '';
    edit(peerA, docId, origin => {
      frameId = createFrame(peerA, docId, shot1, { assetId: null }, origin);
    });
    syncPeers(peerA, peerB);

    // Remote peer B only edits caption (no frameFields write).
    const capB = productionText(peerB, 'frameCaption', docId, frameId)!;
    capB.insert(0, 'Important director caption from Peer B');
    syncPeers(peerA, peerB);

    // Creator A hits Undo on frame creation.
    history(peerA, docId).undo();
    syncPeers(peerA, peerB);

    // Spec (modules-2-3.md / SB10): remote peer's caption must NOT vanish — frame must appear in Recovery with the caption.
    const projB = projectStoryboard(peerB, docId, src);
    const recovered = projB.recovery.find(f => f.id === frameId);
    expect(recovered, 'Frame with remote caption should be surfaced in Recovery instead of vanishing').toBeDefined();
    expect(recovered?.caption).toBe('Important director caption from Peer B');

    peerA.destroy();
    peerB.destroy();
  });

  test('SB10: incomplete recovery frame left after creator Undo + remote image edit must be recoverable via Move to shot', () => {
    const { src, headings, linesFor } = makeScript();
    const docId = 'script-undo-trap';
    const peerA = new Y.Doc();
    const peerB = new Y.Doc();

    const shot1 = anchorShot(peerA, docId, src, [linesFor(headings[0].id)[1]], () => false, { title: 'Shot 1' });
    let frameId = '';
    edit(peerA, docId, origin => {
      frameId = createFrame(peerA, docId, shot1, { assetId: null }, origin);
    });
    syncPeers(peerA, peerB);

    // Peer B attaches an image to the frame.
    const assetB = crypto.randomUUID();
    setFrameAsset(peerB, docId, frameId, assetB);
    syncPeers(peerA, peerB);

    // Peer A hits Undo on frame creation -> frame becomes incomplete in Recovery.
    history(peerA, docId).undo();
    syncPeers(peerA, peerB);

    const beforeRecover = projectStoryboard(peerB, docId, src);
    const trapped = beforeRecover.recovery.find(f => f.id === frameId);
    expect(trapped).toBeDefined();
    expect(trapped?.assetId).toBe(assetB);
    expect(trapped?.deleted).toBe(false);
    expect(trapped?.incomplete).toBe(true);

    // Recovery UI only renders "Move to shot" for this frame (deleted=false, ownerStatus='missing-shot'),
    // which calls moveFrame(). Moving it to an active shot MUST succeed instead of throwing 'This frame is unavailable.'!
    expect(() => moveFrame(peerB, docId, frameId, shot1, null, null)).not.toThrow();

    const afterRecover = projectStoryboard(peerB, docId, src);
    const active = afterRecover.groups.flatMap(g => g.frames).find(f => f.id === frameId);
    expect(active, 'Frame should be restored onto shot1 after Move to shot').toBeDefined();
    expect(active?.assetId).toBe(assetB);

    peerA.destroy();
    peerB.destroy();
  });

  test('SB10: Storyboard UndoManager must be isolated per script in a multi-script project', () => {
    const { src, headings, linesFor } = makeScript();
    const projectDoc = new Y.Doc();
    const docA = 'script-a';
    const docB = 'script-b';

    const shotA = anchorShot(projectDoc, docA, src, [linesFor(headings[0].id)[1]], () => false, { title: 'A Shot' });
    const shotB = anchorShot(projectDoc, docB, src, [linesFor(headings[0].id)[1]], () => false, { title: 'B Shot' });

    // Edit Script A storyboard: create a frame.
    let frameA = '';
    edit(projectDoc, docA, origin => {
      frameA = createFrame(projectDoc, docA, shotA, { assetId: null }, origin);
    });
    expect(projectStoryboard(projectDoc, docA, src).groups[0].frames).toHaveLength(1);

    // Switch to Script B storyboard (no edits made on Script B yet) and inspect its undo target.
    // builder: Exercise the actual Script B history key after creating the frame in Script A.
    const mgrB = history(projectDoc, docB);
    if (mgrB.canUndo()) mgrB.undo();

    expect(
      projectStoryboard(projectDoc, docA, src).groups[0].frames.some(f => f.id === frameA),
      'Undoing while viewing Script B must not silently undo Script A storyboard frames',
    ).toBe(true);

    expect(projectStoryboard(projectDoc, docB, src).groups[0].shot.id).toBe(shotB);
    projectDoc.destroy();
  });
});

describe('SB11 & SB13: Upload conflict resolution, deletion races, and role downgrade', () => {
  test('offline replace vs remote replace triggers conflict, force resolves while preserving remote caption, and delete/role races never resurrect', () => {
    const { src, headings, linesFor } = makeScript();
    const docId = 'script-upload-races';
    const doc = new Y.Doc();

    const shot1 = anchorShot(doc, docId, src, [linesFor(headings[0].id)[1]], () => false, { title: 'Shot 1' });
    const origAsset = crypto.randomUUID();
    const remoteAsset = crypto.randomUUID();
    const offlineAsset = crypto.randomUUID();
    const frameId = createFrame(doc, docId, shot1, { assetId: origAsset, caption: 'Initial' });

    // Remote peer replaces image AND updates caption while local replace was queued offline (expectedAssetId = origAsset).
    setFrameAsset(doc, docId, frameId, remoteAsset);
    productionText(doc, 'frameCaption', docId, frameId)!.insert(7, ' + remote note');

    // Reconnect: applyFrameUpload detects conflict without overwriting remoteAsset.
    const conflict = applyFrameUpload(
      doc,
      { docId, frameId, assetId: offlineAsset, expectedAssetId: origAsset },
      () => true,
      'upload',
    );
    expect(conflict).toEqual({ status: 'conflict', currentAssetId: remoteAsset, uploadedAssetId: offlineAsset });
    expect(projectStoryboard(doc, docId, src).frames.find(f => f.id === frameId)!.assetId).toBe(remoteAsset);

    // User chooses "Use uploaded image" (force: true) -> attaches offlineAsset AND preserves remote caption!
    const forced = applyFrameUpload(
      doc,
      { docId, frameId, assetId: offlineAsset, expectedAssetId: origAsset, force: true },
      () => true,
      'upload',
    );
    expect(forced).toEqual({ status: 'applied' });
    const afterForce = projectStoryboard(doc, docId, src).frames.find(f => f.id === frameId)!;
    expect(afterForce.assetId).toBe(offlineAsset);
    expect(afterForce.caption).toBe('Initial + remote note');

    // Race 2: Frame deleted mid-upload -> rejects without resurrecting frame; restoring frame allows retry!
    const nextAsset = crypto.randomUUID();
    setFrameDeleted(doc, docId, frameId, true);
    expect(() => applyFrameUpload(
      doc,
      { docId, frameId, assetId: nextAsset, expectedAssetId: offlineAsset },
      () => true,
      'upload',
    )).toThrow('Restore the frame before attaching the uploaded image.');
    expect(projectStoryboard(doc, docId, src).frames.find(f => f.id === frameId)!.deleted).toBe(true);
    expect(projectStoryboard(doc, docId, src).frames.find(f => f.id === frameId)!.assetId).toBe(offlineAsset);

    // Restore frame -> retry attaches nextAsset.
    setFrameDeleted(doc, docId, frameId, false);
    expect(applyFrameUpload(
      doc,
      { docId, frameId, assetId: nextAsset, expectedAssetId: offlineAsset },
      () => true,
      'upload',
    )).toEqual({ status: 'applied' });
    expect(projectStoryboard(doc, docId, src).frames.find(f => f.id === frameId)!.assetId).toBe(nextAsset);

    // Race 3: Shot deleted mid-upload -> rejects without resurrecting shot; restoring shot allows retry!
    const thirdAsset = crypto.randomUUID();
    writeFields(doc, docId, [['shotFields', shot1, 'deleted', true]]);
    expect(() => applyFrameUpload(
      doc,
      { docId, frameId, assetId: thirdAsset, expectedAssetId: nextAsset },
      () => true,
      'upload',
    )).toThrow('Restore the shot before attaching the uploaded image.');
    expect(projectStoryboard(doc, docId, src).frames.find(f => f.id === frameId)!.assetId).toBe(nextAsset);

    writeFields(doc, docId, [['shotFields', shot1, 'deleted', false]]);
    expect(applyFrameUpload(
      doc,
      { docId, frameId, assetId: thirdAsset, expectedAssetId: nextAsset },
      () => true,
      'upload',
    )).toEqual({ status: 'applied' });

    // Race 4: Role downgraded mid-upload -> rejects without mutating frame!
    const fourthAsset = crypto.randomUUID();
    expect(() => applyFrameUpload(
      doc,
      { docId, frameId, assetId: fourthAsset, expectedAssetId: thirdAsset },
      () => false,
      'upload',
    )).toThrow('Editing access changed');
    expect(projectStoryboard(doc, docId, src).frames.find(f => f.id === frameId)!.assetId).toBe(thirdAsset);

    // Duplicate frame preserves asset, caption, alt and places after source.
    const dupId = duplicateFrame(doc, docId, frameId);
    const dup = projectStoryboard(doc, docId, src).frames.find(f => f.id === dupId)!;
    expect(dup.assetId).toBe(thirdAsset);
    expect(dup.caption).toBe('Initial + remote note');

    doc.destroy();
  });
});
