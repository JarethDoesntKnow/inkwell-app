import fc from 'fast-check';
import { expect, test } from 'vitest';
import * as Y from 'yjs';
import { addMoodCard, createMoodBoard, finishMoodUpload, moodUploadBasis, projectMoodBoards, restoreMoodCard, updateMoodFields } from '@inkwell/shared/modules/moodboards';
import { anchorShot, shotSources } from '@inkwell/shared/modules/shot-list';
import { createFrame, projectStoryboard, setFrameDeleted } from '@inkwell/shared/modules/storyboard';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { applyFrameUpload } from '../src/modules/storyboard/attachment.js';

const source = shotSources(parseFountain('INT. KITCHEN - DAY\n\nAlice brews coffee.'));
const docId = 'script';
const sync = (target: Y.Doc, sender: Y.Doc) => Y.applyUpdate(target, Y.encodeStateAsUpdate(sender));
const shot = (doc: Y.Doc) => anchorShot(doc, docId, source, [...source.printable.keys()].slice(1), () => false, { title: 'Wide' });
const options = { numRuns: Number(process.env.FUZZ_RUNS ?? 150), seed: Number(process.env.FUZZ_SEED ?? 91731) };

test('partitioned image choices converge independently of which upload completes last', () => {
  fc.assert(fc.property(fc.uniqueArray(fc.uuid(), { minLength: 2, maxLength: 2 }), fc.boolean(), fc.nat(10000),
    ([older, newer], olderCompletesLast, gap) => {
      const a = new Y.Doc(), b = new Y.Doc();
      const writer = { writer: 'a', clock: 0 };
      try {
        const board = createMoodBoard(a, writer, 'References');
        const card = addMoodCard(a, writer, board, 'image', 'Photo');
        const moodBasis = moodUploadBasis(a, card);
        const frameId = createFrame(a, docId, shot(a));
        const assetOperation = projectStoryboard(a, docId, source).frames[0].assetOperation;
        sync(b, a);
        (olderCompletesLast ? [1, 0] : [0, 1]).forEach((index, completion) => {
          const doc = index === 0 ? a : b;
          const assetId = index === 0 ? older : newer;
          const chosenAt = 100 + index * (gap + 1);
          expect(finishMoodUpload(doc, { writer: String(index), clock: 1000 + completion }, card, moodBasis, assetId, undefined, chosenAt)).toBe(true);
          expect(applyFrameUpload(doc, { docId, frameId, assetId, assetOperation, expectedAssetId: null, chosenAt }, () => true, null).status)
            .toBe('applied');
        });
        sync(a, b);
        sync(b, a);
        for (const doc of [a, b]) {
          expect(projectMoodBoards(doc).byCard.get(card)).toMatchObject({ assetId: newer, conflicts: ['assetId'] });
          const frame = projectStoryboard(doc, docId, source).frames[0];
          expect(frame).toMatchObject({ assetId: newer, assetConflicts: [older] });
        }
      } finally {
        a.destroy();
        b.destroy();
      }
    }), options);
});

test('queued choices completing after peer sync retain their original basis until deletion', () => {
  fc.assert(fc.property(fc.uniqueArray(fc.uuid(), { minLength: 2, maxLength: 2 }), fc.boolean(), fc.constantFrom('live', 'deleted', 'recovered'),
    ([first, second], queuedIsNewer, state) => {
      const a = new Y.Doc(), b = new Y.Doc();
      const writer = { writer: 'a', clock: 0 };
      const peer = { writer: 'b', clock: 0 };
      try {
        const board = createMoodBoard(a, writer, 'References');
        const card = addMoodCard(a, writer, board, 'image', 'Photo');
        const basis = moodUploadBasis(a, card);
        const frameId = createFrame(a, docId, shot(a));
        const assetOperation = projectStoryboard(a, docId, source).frames[0].assetOperation;
        const completeFrame = (doc: Y.Doc, assetId: string, chosenAt: number) => applyFrameUpload(doc, {
          docId, frameId, assetId, chosenAt, assetOperation, expectedAssetId: null,
        }, () => true, undefined);
        sync(b, a);
        expect(finishMoodUpload(b, peer, card, basis, first, undefined, 200)).toBe(true);
        expect(completeFrame(b, first, 200).status).toBe('applied');
        const deleted = state === 'deleted';
        if (state === 'recovered') {
          updateMoodFields(b, peer, 'mbBoards', board, { exists: false });
          const destination = createMoodBoard(b, peer, 'Recovered references');
          restoreMoodCard(b, peer, card, destination, destination);
        }
        if (deleted) {
          updateMoodFields(b, peer, 'mbCards', card, { exists: false });
          setFrameDeleted(b, docId, frameId, true);
        }
        sync(a, b);
        const time = queuedIsNewer ? 300 : 100;
        expect(finishMoodUpload(a, writer, card, basis, second, undefined, time)).toBe(!deleted);
        if (deleted) {
          expect(() => completeFrame(a, second, time)).toThrow('Restore the frame');
          expect(projectMoodBoards(a).byCard.get(card)?.exists).toBe(false);
        } else {
          expect(completeFrame(a, second, time)).toEqual({
            status: 'conflict', currentAssetId: first, uploadedAssetId: second,
          });
          const current = queuedIsNewer ? second : first;
          sync(b, a);
          for (const doc of [a, b]) {
            expect(projectMoodBoards(doc).byCard.get(card)).toMatchObject({ assetId: current, conflicts: ['assetId'] });
            expect(projectStoryboard(doc, docId, source).frames[0].assetId).toBe(first);
          }
        }
      } finally {
        a.destroy();
        b.destroy();
      }
    }), options);
});

const choices = fc.uniqueArray(fc.uniqueArray(fc.record({ id: fc.uuid(), time: fc.nat(100_000) }), {
  minLength: 1, maxLength: 5, selector: choice => choice.time,
}), { minLength: 2, maxLength: 4 });

test('selection time orders the heads of arbitrarily deep concurrent image branches', () => {
  fc.assert(fc.property(choices, fc.boolean(), (branches, reverseMerge) => {
    const main = new Y.Doc();
    const peers = branches.map(() => new Y.Doc());
    const writer = { writer: 'main', clock: 0 };
    try {
      const board = createMoodBoard(main, writer, 'References');
      const card = addMoodCard(main, writer, board, 'image', 'Photo');
      const frameId = createFrame(main, docId, shot(main));
      const heads = branches.map((choices, branch) => {
        const doc = peers[branch];
        const replica = { writer: 'peer-' + branch, clock: 0 };
        sync(doc, main);
        const ordered = choices.map(choice => ({ ...choice, time: choice.time * branches.length + branch }))
          .sort((a, b) => a.time - b.time);
        for (const choice of ordered) {
          expect(finishMoodUpload(doc, replica, card, moodUploadBasis(doc, card), choice.id, undefined, choice.time)).toBe(true);
          const frame = projectStoryboard(doc, docId, source).frames[0];
          expect(applyFrameUpload(doc, {
            docId, frameId, assetId: choice.id, chosenAt: choice.time,
            expectedAssetId: frame.assetId, assetOperation: frame.assetOperation,
          }, () => true, undefined).status).toBe('applied');
        }
        return ordered.at(-1)!;
      });
      const newest = heads.sort((a, b) => b.time - a.time)[0].id;
      for (const doc of reverseMerge ? [...peers].reverse() : peers) sync(main, doc);
      expect(projectMoodBoards(main).byCard.get(card)?.assetId).toBe(newest);
      expect(projectStoryboard(main, docId, source).frames[0].assetId).toBe(newest);
    } finally {
      main.destroy();
      peers.forEach(doc => doc.destroy());
    }
  }), options);
});
