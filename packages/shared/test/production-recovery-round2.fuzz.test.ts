import fc from 'fast-check';
import { expect, test } from 'vitest';
import * as Y from 'yjs';
import {
  addMoodCard, addMoodLink, createMoodBoard, finishMoodUpload, moodText, moodUploadBasis, projectMoodBoards, restoreMoodCard, updateMoodFields,
} from '@inkwell/shared/modules/moodboards';
import { anchorShot, positionBetween, productionText, projectShots, shotMaps, shotSources, writeFields } from '@inkwell/shared/modules/shot-list';
import { createFrame, dismissRecoveredFrame, moveFrame, projectStoryboard, setFrameAsset } from '@inkwell/shared/modules/storyboard';
import { parseFountain } from '@inkwell/shared/modules/transfer';

const options = { numRuns: Number(process.env.FUZZ_RUNS ?? 150), seed: Number(process.env.FUZZ_SEED ?? 91731) };
const docId = 'script';
const source = shotSources(parseFountain('INT. KITCHEN - DAY\n\nAlice brews coffee.'));
const newShot = (doc: Y.Doc) => anchorShot(doc, docId, source, [...source.printable.keys()].slice(1), () => false, { title: 'Wide' });
const remote = Symbol('remote');
const sync = (target: Y.Doc, sender: Y.Doc) => Y.applyUpdate(target, Y.encodeStateAsUpdate(sender), remote);

function checkUndo(
  roots: readonly string[], undoFirst: boolean,
  create: (author: Y.Doc) => string,
  edit: (peer: Y.Doc, id: string) => (doc: Y.Doc) => void,
  setup?: (author: Y.Doc) => void,
) {
  const author = new Y.Doc(), peer = new Y.Doc(), reload = new Y.Doc();
  setup?.(author);
  const history = new Y.UndoManager(roots.map(root => author.getMap(root)));
  try {
    const id = create(author);
    sync(peer, author);
    const check = edit(peer, id);
    if (undoFirst) history.undo();
    sync(author, peer);
    if (!undoFirst) history.undo();
    sync(peer, author);
    sync(reload, peer);
    for (const doc of [author, peer, reload]) check(doc);
  } finally {
    history.destroy();
    author.destroy();
    peer.destroy();
    reload.destroy();
  }
}

const content = fc.stringMatching(/^[a-zA-Z0-9]{1,40}$/);

test('Mood Boards recovers each independently edited field and board link after creation undo', () => {
  fc.assert(fc.property(content, fc.uuid(), fc.boolean(), (text, assetId, undoFirst) => {
    let board: string;
    const replica = { writer: 'author', clock: 0 };
    const peerReplica = { writer: 'peer', clock: 0 };
    for (const field of ['caption', 'assetId', 'alt', 'attribution', 'sourceUrl'] as const) {
      const value = field === 'assetId' ? assetId : field === 'sourceUrl' ? 'https://example.test/' + text : text;
      checkUndo(['mbCards'], undoFirst, doc => addMoodCard(doc, replica, board, 'image', 'Photo'), (peer, id) => {
        if (field === 'caption') peer.getText(moodText(id, field)).insert(0, value);
        else if (field === 'assetId') finishMoodUpload(peer, peerReplica, id, moodUploadBasis(peer, id), value, undefined, 1000);
        else updateMoodFields(peer, peerReplica, 'mbCards', id, { [field]: value });
        return doc => {
          expect(projectMoodBoards(doc).orphans).toContainEqual(expect.objectContaining({ id, [field]: value }));
        };
      }, doc => { board = createMoodBoard(doc, replica, 'References'); });
    }
    checkUndo(['mbBoards'], undoFirst, doc => createMoodBoard(doc, replica, 'References'), (peer, id) => {
      const link = addMoodLink(peer, peerReplica, id, { kind: 'location', id: assetId }, text);
      return doc => {
        expect(projectMoodBoards(doc).recoveredLinks).toContainEqual(expect.objectContaining({ id: link, label: text }));
      };
    });
  }), options);
});

test('Shot List recovers independent peer notes, image, description, and line references after creation undo', () => {
  fc.assert(fc.property(content, fc.uuid(), fc.boolean(), (text, assetId, undoFirst) => {
    checkUndo(shotMaps, undoFirst, newShot, (peer, id) => {
      productionText(peer, 'shotNotes', docId, id)!.insert(0, text);
      return doc => { expect(projectShots(doc, docId, source).recovery).toContainEqual(expect.objectContaining({ id, notes: text })); };
    });
    for (const alt of ['', text]) checkUndo(shotMaps, undoFirst, newShot, (peer, id) => {
      const image = crypto.randomUUID();
      writeFields(peer, docId, [
        ['shotImageFields', image, 'exists', true], ['shotImageFields', image, 'shotId', id],
        ['shotImageFields', image, 'assetId', assetId], ['shotImageFields', image, 'position', positionBetween(null, null)],
      ]);
      if (alt) productionText(peer, 'shotImageAlt', docId, image)!.insert(0, alt);
      return doc => { expect(projectShots(doc, docId, source).recovery.find(shot => shot.id === id)?.images)
        .toContainEqual(expect.objectContaining({ id: image, assetId, alt })); };
    });
    checkUndo(shotMaps, undoFirst, newShot, (peer, id) => {
      const shot = projectShots(peer, docId, source).active[0];
      const ref = crypto.randomUUID();
      const lineId = shot.refs[0].lineId;
      writeFields(peer, docId, [
        ['shotRefFields', ref, 'exists', true], ['shotRefFields', ref, 'shotId', id],
        ['shotRefFields', ref, 'generation', shot.generation], ['shotRefFields', ref, 'lineId', lineId],
        ['shotRefFields', ref, 'position', positionBetween(null, null)],
      ]);
      return doc => { expect(projectShots(doc, docId, source).recovery.find(shot => shot.id === id)?.refs)
        .toContainEqual(expect.objectContaining({ id: ref, lineId })); };
    });
  }), options);
});

test('Storyboard recovers independently edited captions, descriptions, images and shot links after creation undo', () => {
  fc.assert(fc.property(content, fc.uuid(), fc.boolean(), (text, assetId, undoFirst) => {
    let shotId: string, secondShot: string;
    for (const field of ['caption', 'alt', 'assetId', 'shotId'] as const) {
      checkUndo(['frameFields'], undoFirst, doc => createFrame(doc, docId, shotId), (peer, id) => {
        const value = field === 'assetId' ? assetId : field === 'shotId' ? secondShot : text;
        if (field === 'caption' || field === 'alt') productionText(peer, field === 'caption' ? 'frameCaption' : 'frameAlt', docId, id)!.insert(0, value);
        else if (field === 'assetId') {
          const operation = projectStoryboard(peer, docId, source).frames[0].assetOperation;
          setFrameAsset(peer, docId, id, value, undefined, operation, 1000);
        } else writeFields(peer, docId, [['frameFields', id, field, value]]);
        return doc => {
          expect(projectStoryboard(doc, docId, source).recovery).toContainEqual(expect.objectContaining({ id, [field]: value }));
        };
      }, doc => { shotId = newShot(doc); secondShot = newShot(doc); });
    }
  }), options);
});

test('recovering or dismissing peer cards and frames preserves their identities and can be undone', () => {
  fc.assert(fc.property(content, fc.uuid(), (caption, assetId) => {
    const author = new Y.Doc(), peer = new Y.Doc();
    const replica = { writer: 'author', clock: 0 };
    const board = createMoodBoard(author, replica, 'References');
    const section = addMoodCard(author, replica, board, 'section', 'Interiors');
    const shotId = newShot(author);
    const history = new Y.UndoManager(['mbCards', 'frameFields'].map(root => author.getMap(root)));
    try {
      const card = addMoodCard(author, replica, board, 'image', 'Photo');
      const frame = createFrame(author, docId, shotId);
      sync(peer, author);
      const peerReplica = { writer: 'peer', clock: 0 };
      finishMoodUpload(peer, peerReplica, card, moodUploadBasis(peer, card), assetId);
      peer.getText(moodText(card, 'caption')).insert(0, caption);
      setFrameAsset(peer, docId, frame, assetId, undefined, projectStoryboard(peer, docId, source).frames[0].assetOperation);
      productionText(peer, 'frameCaption', docId, frame)!.insert(0, caption);
      history.undo();
      sync(author, peer);

      const moodRecovery = () => projectMoodBoards(author).orphans.find(item => item.id === card);
      const frameRecovery = () => projectStoryboard(author, docId, source).recovery.find(item => item.id === frame);
      const checkRecovered = () => {
        expect(moodRecovery()).toMatchObject({ caption, assetId });
        expect(frameRecovery()).toMatchObject({ caption, assetId });
      };
      checkRecovered();

      restoreMoodCard(author, replica, card, board, section);
      moveFrame(author, docId, frame, shotId, null, null);
      expect(projectMoodBoards(author).byCard.get(card)).toMatchObject({ caption, assetId, placement: { parentId: section }, recovery: false });
      expect(projectStoryboard(author, docId, source).active.find(item => item.id === frame)).toMatchObject({ caption, assetId });
      history.undo();
      checkRecovered();

      updateMoodFields(author, replica, 'mbCards', card, { exists: false });
      dismissRecoveredFrame(author, docId, frame);
      expect(moodRecovery()).toBeUndefined();
      expect(frameRecovery()).toBeUndefined();
      history.undo();
      checkRecovered();
    } finally {
      history.destroy();
      author.destroy();
      peer.destroy();
    }
  }), options);
});
