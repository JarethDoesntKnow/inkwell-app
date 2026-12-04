import fc from 'fast-check';
import { expect, test } from 'vitest';
import * as Y from 'yjs';
import { collectProductionGarbage, retainedAttachmentIds } from '@inkwell/shared/kernel';
import {
  addMoodCard, collectMoodBoards, createMoodBoard, finishMoodUpload, moodUploadBasis, projectMoodBoards,
} from '@inkwell/shared/modules/moodboards';
import { anchorShot, collectShots, positionBetween, projectShots, shotMaps, shotSources, writeFields } from '@inkwell/shared/modules/shot-list';
import { collectStoryboard } from '@inkwell/shared/modules/storyboard';
import { parseFountain } from '@inkwell/shared/modules/transfer';

const options = { numRuns: Number(process.env.FUZZ_RUNS ?? 150), seed: Number(process.env.FUZZ_SEED ?? 91731) };
const script = parseFountain('INT. KITCHEN - DAY\n\nAlice brews coffee.');
const source = shotSources(script);
const docId = 'script';
const sync = (target: Y.Doc, sender: Y.Doc) => Y.applyUpdate(target, Y.encodeStateAsUpdate(sender));

test('undoing image-card creation leaves a peer’s image-only replacement visible in recovery', () => {
  const author = new Y.Doc({ gcFilter: collectProductionGarbage });
  const peer = new Y.Doc({ gcFilter: collectProductionGarbage });
  const board = createMoodBoard(author, { writer: 'author', clock: 0 }, 'References');
  const history = new Y.UndoManager(author.getMap('mbCards'));
  try {
    const id = addMoodCard(author, { writer: 'author', clock: 0 }, board, 'image', 'Photo');
    sync(peer, author);
    const asset = crypto.randomUUID();
    expect(finishMoodUpload(peer, { writer: 'peer', clock: 0 }, id, moodUploadBasis(peer, id), asset)).toBe(true);
    expect(projectMoodBoards(peer).byCard.get(id)?.assetId).toBe(asset);

    history.undo();
    sync(author, peer);
    sync(peer, author);
    for (const doc of [author, peer]) {
      expect([...retainedAttachmentIds(doc, 'mbCards')]).toContain(asset);
      expect(projectMoodBoards(doc).orphans).toContainEqual(expect.objectContaining({ id, assetId: asset }));
    }
  } finally {
    history.destroy();
    author.destroy();
    peer.destroy();
  }
});

test('undoing shot creation leaves a peer’s reference image visible in recovery', () => {
  const author = new Y.Doc({ gcFilter: collectProductionGarbage });
  const peer = new Y.Doc({ gcFilter: collectProductionGarbage });
  const history = new Y.UndoManager(shotMaps.map(map => author.getMap(map)));
  try {
    const shotId = anchorShot(author, docId, source, [...source.printable.keys()].slice(1), () => false, { title: 'Wide' });
    const imageId = crypto.randomUUID();
    const assetId = crypto.randomUUID();
    sync(peer, author);
    writeFields(peer, docId, [
      ['shotImageFields', imageId, 'exists', true], ['shotImageFields', imageId, 'shotId', shotId],
      ['shotImageFields', imageId, 'assetId', assetId], ['shotImageFields', imageId, 'position', positionBetween(null, null)],
    ]);
    expect(projectShots(peer, docId, source).active[0]?.images[0]?.assetId).toBe(assetId);

    history.undo();
    sync(author, peer);
    sync(peer, author);
    for (const doc of [author, peer]) {
      expect([...retainedAttachmentIds(doc, 'shotImageFields')]).toContain(assetId);
      expect(projectShots(doc, docId, source).recovery.flatMap(shot => shot.images))
        .toContainEqual(expect.objectContaining({ id: imageId, assetId }));
    }
  } finally {
    history.destroy();
    author.destroy();
    peer.destroy();
  }
});

test('archives reject wrong-shape serialized operation roots even with a valid map sibling', () => {
  const collectors = {
    mbCards: (project: Y.Doc) => collectMoodBoards(project),
    frameFields: (project: Y.Doc) => collectStoryboard({ project, docId, script }, true),
    shotImageFields: (project: Y.Doc) => collectShots({ project, docId, script }, true),
  };
  fc.assert(fc.property(
    // builder: Preserve literal types for all three archive collector keys.
    fc.constantFrom('mbCards' as const, 'frameFields' as const, 'shotImageFields' as const),
    fc.string({ minLength: 1, maxLength: 60 }),
    fc.boolean(),
    (root, value, deleteSequence) => {
      const sender = new Y.Doc();
      const snapshot = new Y.Doc();
      try {
        createMoodBoard(sender, { writer: 'author', clock: 0 }, 'References');
        const array = sender.getArray(root);
        array.push([value]);
        if (deleteSequence) array.delete(0, 1);
        sync(snapshot, sender);
        expect(() => collectors[root](snapshot)).toThrow(/repair/i);
      } finally {
        sender.destroy();
        snapshot.destroy();
      }
    },
  ), options);
});
