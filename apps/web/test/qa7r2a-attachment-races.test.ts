import fc from 'fast-check';
import { expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { addMoodCard, createMoodBoard, finishMoodUpload, moodUploadBasis, projectMoodBoards } from '@inkwell/shared/modules/moodboards';
import { anchorShot, projectShots, shotSources, writeFields } from '@inkwell/shared/modules/shot-list';
import { createFrame, projectStoryboard, setFrameAsset } from '@inkwell/shared/modules/storyboard';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { attachUpload } from '../src/modules/shot-list/attachment.js';
import { applyFrameUpload } from '../src/modules/storyboard/attachment.js';

const source = shotSources(parseFountain('INT. KITCHEN - DAY\n\nAlice brews coffee.'));
const docId = 'script';
const sync = (target: Y.Doc, sender: Y.Doc) => Y.applyUpdate(target, Y.encodeStateAsUpdate(sender));
const shot = (doc: Y.Doc) => anchorShot(doc, docId, source, [...source.printable.keys()].slice(1), () => false, { title: 'Wide' });
const options = { numRuns: Number(process.env.FUZZ_RUNS ?? 150), seed: Number(process.env.FUZZ_SEED ?? 91731) };

test('Storyboard rejects an observed ABA and preserves an unseen explicit replacement on merge', () => {
  fc.assert(fc.property(fc.uniqueArray(fc.uuid(), { minLength: 3, maxLength: 3 }), fc.boolean(), ([original, replacement, upload], syncFirst) => {
    const author = new Y.Doc();
    const peer = new Y.Doc();
    try {
      const frameId = createFrame(author, docId, shot(author), { assetId: original });
      const assetOperation = projectStoryboard(author, docId, source).frames[0].assetOperation;
      sync(peer, author);
      setFrameAsset(peer, docId, frameId, replacement);
      setFrameAsset(peer, docId, frameId, original);
      if (syncFirst) sync(author, peer);

      expect(applyFrameUpload(author, {
        docId, frameId, assetId: upload, expectedAssetId: original, assetOperation,
      }, () => true, null).status).toBe(syncFirst ? 'conflict' : 'applied');
      if (!syncFirst) sync(author, peer);
      sync(peer, author);
      for (const doc of [author, peer]) {
        expect(projectStoryboard(doc, docId, source).frames[0].assetId).toBe(original);
      }
    } finally {
      author.destroy();
      peer.destroy();
    }
  }), options);
});

test('Shot List replay keeps a newer image or a deleted attachment with the same identity', () => {
  fc.assert(fc.property(fc.uniqueArray(fc.uuid(), { minLength: 2, maxLength: 2 }), ([older, newer]) => {
    const author = new Y.Doc();
    const peer = new Y.Doc();
    try {
      const shotId = shot(author);
      const id = crypto.randomUUID();
      const attempt = (doc: Y.Doc, assetId: string) => attachUpload(doc, { docId, shotId, id, assetId }, () => true, null);
      sync(peer, author);
      attempt(peer, newer);
      sync(author, peer);
      expect(() => attempt(author, older)).toThrow(/newer image/i);
      expect(projectShots(author, docId, source).active[0].images.map(image => image.assetId)).toEqual([newer]);
      writeFields(peer, docId, [['shotImageFields', id, 'deleted', true]]);
      sync(author, peer);
      attempt(author, newer);
      expect(projectShots(author, docId, source).active[0].images).toEqual([]);
    } finally {
      author.destroy();
      peer.destroy();
    }
  }), options);
});

test('a Mood Boards upload already attached by a peer survives an older response during a partition', () => {
  const slow = new Y.Doc();
  const fast = new Y.Doc();
  try {
    const slowWriter = { writer: 'slow', clock: 0 };
    const fastWriter = { writer: 'fast', clock: 0 };
    const board = createMoodBoard(slow, slowWriter, 'References');
    const card = addMoodCard(slow, slowWriter, board, 'image', 'Photo');
    // builder: Record the pick order separately so the delayed response models an older selection.
    const oldBasis = moodUploadBasis(slow, card);
    sync(fast, slow);

    const newer = crypto.randomUUID();
    expect(finishMoodUpload(fast, fastWriter, card, moodUploadBasis(fast, card), newer, undefined, 2000)).toBe(true);
    expect(projectMoodBoards(fast).byCard.get(card)?.assetId).toBe(newer);
    // An unrelated local edit advances the delayed uploader's clock.
    createMoodBoard(slow, slowWriter, 'Other references');
    expect(finishMoodUpload(slow, slowWriter, card, oldBasis, crypto.randomUUID(), undefined, 1000)).toBe(true);
    sync(fast, slow);
    expect(projectMoodBoards(fast).byCard.get(card)?.assetId).toBe(newer);
  } finally {
    slow.destroy();
    fast.destroy();
  }
});

test('a Storyboard upload already attached by a peer survives an older response during a partition', () => {
  const slow = new Y.Doc();
  const fast = new Y.Doc();
  try {
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    const frameId = createFrame(slow, docId, shot(slow));
    const assetOperation = projectStoryboard(slow, docId, source).frames[0].assetOperation;
    sync(fast, slow);
    // builder: Supply the selection times independently of the mocked completion clock.
    const complete = (doc: Y.Doc, assetId: string, chosenAt: number) => applyFrameUpload(doc, {
      docId, frameId, assetId, expectedAssetId: null, assetOperation, chosenAt,
    }, () => true, null);
    const newer = crypto.randomUUID();
    vi.mocked(Date.now).mockReturnValue(1_700_000_001_000);
    expect(complete(fast, newer, 1_700_000_000_500).status).toBe('applied');
    expect(projectStoryboard(fast, docId, source).frames[0].assetId).toBe(newer);
    vi.mocked(Date.now).mockReturnValue(1_700_000_002_000);
    expect(complete(slow, crypto.randomUUID(), 1_700_000_000_100).status).toBe('applied');
    sync(fast, slow);
    expect(projectStoryboard(fast, docId, source).frames[0].assetId).toBe(newer);
  } finally {
    vi.restoreAllMocks();
    slow.destroy();
    fast.destroy();
  }
});
