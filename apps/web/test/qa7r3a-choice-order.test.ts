import fc from 'fast-check';
import { expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { addMoodCard, createMoodBoard, finishMoodUpload, moodUploadBasis, projectMoodBoards } from '@inkwell/shared/modules/moodboards';
import { anchorShot, productionText, shotSources } from '@inkwell/shared/modules/shot-list';
import { createFrame, projectStoryboard } from '@inkwell/shared/modules/storyboard';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { applyFrameUpload } from '../src/modules/storyboard/attachment.js';

const docId = 'script';
const source = shotSources(parseFountain('INT. KITCHEN - DAY\n\nAlice brews coffee.'));
const sync = (target: Y.Doc, sender: Y.Doc) => Y.applyUpdate(target, Y.encodeStateAsUpdate(sender));
const opts = { numRuns: Number(process.env.FUZZ_RUNS ?? 150), seed: Number(process.env.FUZZ_SEED ?? 91731) };
const assets = (count: number) => fc.uniqueArray(fc.uuid(), { minLength: count, maxLength: count });

test('Storyboard selects the latest pick even when it replaces an earlier upload on a partitioned replica', () => {
  fc.assert(fc.property(assets(3), fc.boolean(), fc.integer({ min: 1, max: 10000 }), ([oldest, middle, newest], reverseMerge, gap) => {
    const a = new Y.Doc(), b = new Y.Doc();
    try {
      const shot = anchorShot(a, docId, source, [...source.printable.keys()].slice(1), () => false, { title: 'Wide' });
      const frameId = createFrame(a, docId, shot);
      productionText(a, 'frameCaption', docId, frameId)!.insert(0, 'Camera direction');
      sync(b, a);
      const frame = (doc: Y.Doc) => projectStoryboard(doc, docId, source).frames[0];
      const complete = (doc: Y.Doc, assetId: string, chosenAt: number) => {
        expect(applyFrameUpload(doc, {
          docId, frameId, assetId, chosenAt, assetOperation: frame(doc).assetOperation,
          expectedAssetId: frame(doc).assetId,
        }, () => true, undefined).status).toBe('applied');
      };
      complete(a, oldest, 1000);
      complete(b, middle, 1000 + gap);
      complete(a, newest, 1000 + 2 * gap);
      expect(frame(a).assetId).toBe(newest);
      if (reverseMerge) sync(b, a);
      sync(a, b);
      sync(b, a);
      for (const doc of [a, b]) {
        expect(frame(doc)).toMatchObject({ assetId: newest, caption: 'Camera direction' });
        expect(frame(doc).assetConflicts).toContain(middle);
      }
    } finally { a.destroy(); b.destroy(); }
  }), opts);
});

test('separate device wall clocks determine partition winner when the earlier picker has a fast clock', () => {
  fc.assert(fc.property(assets(2), fc.integer({ min: 1, max: 600000 }), ([earlier, later], skew) => {
    const fastClock = new Y.Doc(), accurateClock = new Y.Doc();
    const writer = { writer: 'fast', clock: 0 };
    try {
      const board = createMoodBoard(fastClock, writer, 'References');
      const card = addMoodCard(fastClock, writer, board, 'image', 'Color');
      const shot = anchorShot(fastClock, docId, source, [...source.printable.keys()].slice(1), () => false, { title: 'Wide' });
      const frameId = createFrame(fastClock, docId, shot);
      const frame = projectStoryboard(fastClock, docId, source).frames[0];
      const basis = moodUploadBasis(fastClock, card);
      sync(accurateClock, fastClock);

      const time = vi.spyOn(Date, 'now');
      for (const [doc, assetId, picked, uploaded] of [
        [fastClock, earlier, 1000 + 2 * skew, 10_000 + 2 * skew],
        [accurateClock, later, 1000 + skew, 20_000 + 2 * skew],
      ] as const) {
        time.mockReturnValue(picked);
        const chosenAt = Date.now();
        time.mockReturnValue(uploaded);
        expect(finishMoodUpload(doc, { writer: assetId, clock: 0 }, card, basis, assetId, undefined, chosenAt)).toBe(true);
        expect(applyFrameUpload(doc, {
          docId, frameId, assetId, chosenAt, expectedAssetId: null, assetOperation: frame.assetOperation,
        }, () => true, undefined).status).toBe('applied');
      }
      sync(fastClock, accurateClock);
      sync(accurateClock, fastClock);
      for (const doc of [fastClock, accurateClock]) {
        expect(projectMoodBoards(doc).byCard.get(card)).toMatchObject({ assetId: earlier, conflicts: ['assetId'] });
        expect(projectStoryboard(doc, docId, source).frames[0]).toMatchObject({ assetId: earlier, assetConflicts: [later] });
      }
    } finally { vi.restoreAllMocks(); fastClock.destroy(); accurateClock.destroy(); }
  }), opts);
});
