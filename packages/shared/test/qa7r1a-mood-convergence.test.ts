import fc from 'fast-check';
import { expect, test } from 'vitest';
import * as Y from 'yjs';
import {
  addMoodCard, addMoodLink, createMoodBoard, editMoodText, finishMoodUpload,
  moodText, moodUploadBasis, moveMoodCard, projectMoodBoards, updateMoodFields,
} from '@inkwell/shared/modules/moodboards';

const runs = Number(process.env.FUZZ_RUNS ?? 75);
const replica = (writer: string) => ({ writer, clock: 0 });

test('section deletion racing moves, inserts and links retains identity and captions in either update order', () => {
  fc.assert(fc.property(fc.string({ maxLength: 80 }), fc.boolean(), (caption, reverse) => {
    const base = new Y.Doc(), left = new Y.Doc(), right = new Y.Doc(), merged = new Y.Doc();
    try {
      const writer = replica('base');
      const board = createMoodBoard(base, writer, 'References');
      const section = addMoodCard(base, writer, board, 'section', 'Interiors');
      const image = addMoodCard(base, writer, board, 'image', 'Window');
      editMoodText(base, image, 'caption', 0, 0, caption);
      const seed = Y.encodeStateAsUpdate(base), vector = Y.encodeStateVector(base);
      for (const doc of [left, right, merged]) Y.applyUpdate(doc, seed);
      const a = replica('left'), b = replica('right');
      updateMoodFields(left, a, 'mbCards', section, { exists: false });
      moveMoodCard(right, b, image, section);
      const additions = [addMoodCard(left, a, board, 'image', 'A'), addMoodCard(right, b, board, 'image', 'B')];
      const links = [
        addMoodLink(left, a, board, { kind: 'character', id: 'cast' }, 'Cast'),
        addMoodLink(right, b, board, { kind: 'location', id: 'set' }, 'Set'),
      ];
      const updates = [Y.encodeStateAsUpdate(left, vector), Y.encodeStateAsUpdate(right, vector)];
      Y.applyUpdate(left, updates[1]);
      Y.applyUpdate(right, updates[0]);
      if (reverse) updates.reverse();
      for (const update of [...updates, ...updates]) Y.applyUpdate(merged, update);
      const ids = (doc: Y.Doc) => projectMoodBoards(doc).boards[0].cards.map(card => card.id);
      expect(ids(left)).toEqual(ids(right));
      expect(ids(merged)).toEqual(ids(right));
      expect(ids(merged).toSorted()).toEqual([image, ...additions].toSorted());
      const projection = projectMoodBoards(merged, () => null);
      expect(projection.byCard.get(image)).toMatchObject({ caption, recovery: true });
      expect(projection.boards[0].links.map(link => link.id).toSorted()).toEqual(links.toSorted());
      expect(projection.boards[0].links.map(link => link.status)).toEqual(['deleted', 'deleted']);
    } finally {
      for (const doc of [base, left, right, merged]) doc.destroy();
    }
  }), { numRuns: runs });
});

test('an upload started against an earlier image cannot beat a concurrent explicit replacement after merge', () => {
  const upload = new Y.Doc(), peer = new Y.Doc();
  try {
    const writer = replica('z-upload');
    const board = createMoodBoard(upload, writer, 'References');
    const card = addMoodCard(upload, writer, board, 'image', 'Window');
    editMoodText(upload, card, 'caption', 0, 0, 'Keep the caption');
    updateMoodFields(upload, writer, 'mbCards', card, { assetId: crypto.randomUUID() });
    const basis = moodUploadBasis(upload, card);
    const replacement = crypto.randomUUID(), late = crypto.randomUUID();
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(upload));
    // builder: Model the explicit replacement as an editor write so it is distinguishable from another upload.
    updateMoodFields(peer, replica('a-editor'), 'mbCards', card, { assetId: replacement });
    expect(finishMoodUpload(upload, writer, card, basis, late)).toBe(true);
    Y.applyUpdate(upload, Y.encodeStateAsUpdate(peer));
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(upload));
    for (const doc of [upload, peer]) {
      expect(projectMoodBoards(doc).byCard.get(card)).toMatchObject({
        assetId: replacement, caption: 'Keep the caption', exists: true,
      });
    }
  } finally {
    upload.destroy();
    peer.destroy();
  }
});

test('undoing an added card leaves the peer-authored caption discoverable in recovery', () => {
  const local = new Y.Doc(), peer = new Y.Doc();
  try {
    const writer = replica('local');
    const board = createMoodBoard(local, writer, 'References');
    const origin = Symbol('Add image');
    const undo = new Y.UndoManager(local.getMap('mbCards'), { trackedOrigins: new Set([origin]) });
    const card = addMoodCard(local, writer, board, 'image', 'Window', origin);
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(local));
    const caption = 'Peer annotated this reference.';
    editMoodText(peer, card, 'caption', 0, 0, caption);
    Y.applyUpdate(local, Y.encodeStateAsUpdate(peer));
    expect(projectMoodBoards(local).byCard.get(card)?.caption).toBe(caption);
    undo.undo();
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(local));

    for (const doc of [local, peer]) {
      expect(doc.getText(moodText(card, 'caption')).toString()).toBe(caption);
      const projection = projectMoodBoards(doc);
      const recovery = [...projection.boards.flatMap(board => board.cards), ...projection.orphans];
      expect(recovery.find(item => item.id === card)).toMatchObject({ caption, recovery: true });
    }
  } finally { local.destroy(); peer.destroy(); }
});
