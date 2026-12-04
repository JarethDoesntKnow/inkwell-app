import { expect, test } from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { anchorShot, productionText, shotSources, writeFields } from '@inkwell/shared/modules/shot-list';
import {
  createFrame, duplicateFrame, moveFrame, projectStoryboard, setFrameAsset, setFrameDeleted,
} from '@inkwell/shared/modules/storyboard';
import { applyFrameUpload } from './attachment.js';
import { edit, history, textHistory } from './history.js';
import { mapSelection } from './TextInput.js';

// Verified with FUZZ_RUNS=1000 on seeds: 91731, 1028467, 4109473, 8675309
const options = { numRuns: Number(process.env.FUZZ_RUNS) || 150, seed: Number(process.env.FUZZ_SEED) || 91731 };

test('structural Undo/Redo restores local frame fields and dynamically scoped text while retaining remote writes (SB10)', () => {
  fc.assert(fc.property(
    fc.string({ minLength: 1, maxLength: 60 }),
    fc.string({ minLength: 1, maxLength: 60 }),
    fc.string({ minLength: 1, maxLength: 40 }),
    (localCaption, remoteCaption, localAlt) => {
      const doc = new Y.Doc(), peer = new Y.Doc();
      const script = parseFountain('INT. STUDIO - DAY\n\nOpening beat.\n\nSecond beat.');
      const source = shotSources(script);
      const lines = [...source.printable.keys()];
      const shotA = anchorShot(doc, 'd', source, [lines[1]], () => false, { title: 'Shot A' });
      const shotB = anchorShot(doc, 'd', source, [lines[2]], () => false, { title: 'Shot B' });
      const asset1 = crypto.randomUUID(), asset2 = crypto.randomUUID();
      Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));

      // Local creates a frame with initial caption/alt and asset1.
      let frameId = '';
      edit(doc, 'd', origin => {
        frameId = createFrame(doc, 'd', shotA, {
          assetId: asset1,
          caption: localCaption,
          alt: localAlt,
          scopeTexts: texts => history(doc, 'd').addToScope(texts),
        }, origin);
      });
      Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc, Y.encodeStateVector(peer)));

      // Local moves frame to shotB and replaces image with asset2 in a separate step.
      edit(doc, 'd', origin => {
        moveFrame(doc, 'd', frameId, shotB, null, null, origin);
        setFrameAsset(doc, 'd', frameId, asset2, origin);
      });

      // Remote peer concurrently edits the frame caption and creates an independent frame in shotA.
      const peerCaption = productionText(peer, 'frameCaption', 'd', frameId)!;
      peerCaption.insert(localCaption.length, remoteCaption);
      const remoteFrame = createFrame(peer, 'd', shotA, { caption: 'Remote frame' });
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer, Y.encodeStateVector(doc)));

      // Undo step 2 (move + asset replacement): returns to shotA and asset1, keeping remote caption and remote frame.
      history(doc, 'd').undo();
      let proj = projectStoryboard(doc, 'd', source);
      let frame = proj.frames.find(f => f.id === frameId)!;
      expect(frame.shotId).toBe(shotA);
      expect(frame.assetId).toBe(asset1);
      expect(frame.caption).toBe(localCaption + remoteCaption);
      expect(proj.frames.some(f => f.id === remoteFrame)).toBe(true);

      // Redo step 2 restores shotB and asset2 while preserving remote caption.
      history(doc, 'd').redo();
      proj = projectStoryboard(doc, 'd', source);
      frame = proj.frames.find(f => f.id === frameId)!;
      expect(frame.shotId).toBe(shotB);
      expect(frame.assetId).toBe(asset2);
      expect(frame.caption).toBe(localCaption + remoteCaption);

      // Duplicate frame (dynamically scoping copied texts), then Undo removes only the duplicate.
      let dupId = '';
      edit(doc, 'd', origin => {
        dupId = duplicateFrame(doc, 'd', frameId, {
          origin,
          scopeTexts: texts => history(doc, 'd').addToScope(texts),
        });
      });
      expect(projectStoryboard(doc, 'd', source).active.some(f => f.id === dupId)).toBe(true);
      history(doc, 'd').undo();
      expect(projectStoryboard(doc, 'd', source).active.some(f => f.id === dupId)).toBe(false);
      expect(projectStoryboard(doc, 'd', source).active.some(f => f.id === frameId)).toBe(true);
      history(doc, 'd').redo();
      const restoredDup = projectStoryboard(doc, 'd', source).frames.find(f => f.id === dupId)!;
      expect(restoredDup.caption).toBe(localCaption + remoteCaption);
      expect(restoredDup.alt).toBe(localAlt);
      expect(restoredDup.assetId).toBe(asset2);

      // Undo delete restores frame with its caption, alt, position and media pointer intact.
      edit(doc, 'd', origin => setFrameDeleted(doc, 'd', frameId, true, origin));
      expect(projectStoryboard(doc, 'd', source).frames.find(f => f.id === frameId)!.deleted).toBe(true);
      history(doc, 'd').undo();
      const undeleted = projectStoryboard(doc, 'd', source).frames.find(f => f.id === frameId)!;
      expect(undeleted.deleted).toBe(false);
      expect(undeleted.caption).toBe(localCaption + remoteCaption);
      expect(undeleted.assetId).toBe(asset2);

      doc.destroy(); peer.destroy();
    },
  ), options);
});

test('focused caption text Undo stays isolated from structural storyboard Undo', () => {
  fc.assert(fc.property(fc.string({ minLength: 1, maxLength: 40 }), fc.string({ minLength: 1, maxLength: 40 }), (first, second) => {
    const doc = new Y.Doc();
    const script = parseFountain('INT. ROOM - DAY\n\nAction.');
    const source = shotSources(script);
    const shotId = anchorShot(doc, 'd', source, [[...source.printable.keys()][1]], () => false, { title: 'Shot' });

    let frameId = '';
    edit(doc, 'd', origin => {
      frameId = createFrame(doc, 'd', shotId, {}, origin);
    });

    const caption = productionText(doc, 'frameCaption', 'd', frameId)!;
    const textOrigin = Symbol('caption input');
    const tm = textHistory(caption);
    tm.addTrackedOrigin(textOrigin);
    doc.transact(() => caption.insert(0, first), textOrigin);
    tm.stopCapturing();
    doc.transact(() => caption.insert(first.length, second), textOrigin);
    tm.stopCapturing();

    // Text undo reverts only the second caption edit, NOT frame creation.
    tm.undo();
    expect(caption.toString()).toBe(first);
    expect(projectStoryboard(doc, 'd', source).active.map(f => f.id)).toEqual([frameId]);

    // Structural undo stack did not capture the focused caption typing.
    expect(history(doc, 'd').canUndo()).toBe(true);
    tm.redo();
    expect(caption.toString()).toBe(first + second);

    doc.destroy();
  }), options);
});

test('remote insertions and deletions before a caption selection preserve the selected text', () => {
  fc.assert(fc.property(fc.string({ minLength: 1 }), fc.string({ minLength: 1 }), fc.nat(500), (value, insertion, n) => {
    const start = Math.min(value.length - 1, n), end = value.length;
    const [left, right] = mapSelection([{ retain: start }, { insert: insertion }], start, end);
    const next = value.slice(0, start) + insertion + value.slice(start);
    expect(next.slice(left, right)).toBe(value.slice(start, end));
    const remove = Math.min(start, insertion.length);
    if (remove) {
      const [from, to] = mapSelection([{ delete: remove }], start, end);
      expect(value.slice(remove).slice(from, to)).toBe(value.slice(start, end));
    }
  }), options);
});

test('frame upload replay, target/shot deletion, role downgrade and concurrent replacement are safe and never drop captions (SB13)', () => {
  fc.assert(fc.property(
    fc.array(
      fc.constantFrom('retry', 'deleteFrame', 'restoreFrame', 'deleteShot', 'restoreShot', 'revoke', 'grant', 'remoteReplace', 'forceResolve'),
      { maxLength: 35 },
    ),
    actions => {
      const doc = new Y.Doc();
      const script = parseFountain('INT. PLACE - DAY\n\nWindow light.');
      const source = shotSources(script);
      const shotId = anchorShot(doc, 'd', source, [[...source.printable.keys()][1]], () => false, { title: 'Shot' });
      const initialAsset = crypto.randomUUID();
      const uploadedAsset = crypto.randomUUID();
      const frameId = createFrame(doc, 'd', shotId, { assetId: initialAsset, caption: 'Keep this caption', alt: 'Keep alt' });

      let allowed = true;
      let frameDeleted = false;
      let shotDeleted = false;
      let currentAsset: string | null = initialAsset;
      const expectedAssetId: string | null = initialAsset;

      for (const action of actions) {
        if (action === 'revoke' || action === 'grant') {
          allowed = action === 'grant';
        } else if (action === 'deleteFrame' || action === 'restoreFrame') {
          frameDeleted = action === 'deleteFrame';
          setFrameDeleted(doc, 'd', frameId, frameDeleted);
        } else if (action === 'deleteShot' || action === 'restoreShot') {
          shotDeleted = action === 'deleteShot';
          writeFields(doc, 'd', [['shotFields', shotId, 'deleted', shotDeleted]]);
        } else if (action === 'remoteReplace') {
          currentAsset = crypto.randomUUID();
          writeFields(doc, 'd', [['frameFields', frameId, 'assetId', currentAsset]]);
        } else if (action === 'retry') {
          const attempt = () => applyFrameUpload(
            doc,
            { docId: 'd', frameId, assetId: uploadedAsset, expectedAssetId },
            () => allowed,
            null,
          );
          if (!allowed || frameDeleted || shotDeleted) {
            expect(attempt).toThrow();
          } else if (currentAsset === uploadedAsset) {
            expect(attempt()).toEqual({ status: 'applied' });
          } else if (currentAsset !== expectedAssetId) {
            // Must offer explicit conflict instead of silently overwriting newer image choice.
            expect(attempt()).toEqual({ status: 'conflict', currentAssetId: currentAsset, uploadedAssetId: uploadedAsset });
          } else {
            expect(attempt()).toEqual({ status: 'applied' });
            currentAsset = uploadedAsset;
          }
        } else if (action === 'forceResolve') {
          const attempt = () => applyFrameUpload(
            doc,
            { docId: 'd', frameId, assetId: uploadedAsset, expectedAssetId, force: true },
            () => allowed,
            null,
          );
          if (!allowed || frameDeleted || shotDeleted) {
            expect(attempt).toThrow();
          } else {
            expect(attempt()).toEqual({ status: 'applied' });
            currentAsset = uploadedAsset;
          }
        }

        const proj = projectStoryboard(doc, 'd', source);
        const frame = proj.frames.find(f => f.id === frameId)!;
        expect(frame.deleted).toBe(frameDeleted);
        expect(frame.ownerStatus === 'deleted-shot').toBe(shotDeleted);
        expect(frame.assetId).toBe(currentAsset);
        expect(frame.caption).toBe('Keep this caption');
        expect(frame.alt).toBe('Keep alt');
      }
      doc.destroy();
    },
  ), options);
});

test('an upload cannot override an ABA replacement on another replica', () => {
  const local = new Y.Doc(), peer = new Y.Doc();
  try {
    const source = shotSources(parseFountain('INT. PLACE - DAY\n\nWindow light.'));
    const shot = anchorShot(local, 'd', source, [[...source.printable.keys()][1]], () => false, { title: 'Shot' });
    const original = crypto.randomUUID();
    const frameId = createFrame(local, 'd', shot, { assetId: original });
    const frame = () => projectStoryboard(local, 'd', source).frames[0];
    const input = { docId: 'd', frameId, expectedAssetId: original, assetOperation: frame().assetOperation, assetId: crypto.randomUUID() };
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(local));
    setFrameAsset(peer, 'd', frameId, crypto.randomUUID());
    setFrameAsset(peer, 'd', frameId, original);
    expect(applyFrameUpload(local, input, () => true, undefined)).toEqual({ status: 'applied' });
    Y.applyUpdate(local, Y.encodeStateAsUpdate(peer));
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(local));
    expect(frame().assetId).toBe(original);
    expect(projectStoryboard(peer, 'd', source).frames[0].assetId).toBe(original);
    expect(applyFrameUpload(local, input, () => true, undefined)).toMatchObject({ status: 'conflict' });
  } finally { local.destroy(); peer.destroy(); }
});
