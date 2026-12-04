import fc from 'fast-check';
import { expect, test } from 'vitest';
import * as Y from 'yjs';
import { collectProductionGarbage, retainedAttachmentIds } from '@inkwell/shared/kernel';
import {
  addMoodCard, addMoodLink, collectMoodBoards, createMoodBoard, duplicateMoodBoards, finishMoodUpload,
  moodText, moodUploadBasis, projectMoodBoards, restoreMoodBoardsArchive, updateMoodFields,
} from '@inkwell/shared/modules/moodboards';
import {
  anchorShot, collectShots, key, positionBetween, productionText, projectShots, restoreShots,
  shotMaps, shotScopeIds, shotSources, writeFields,
} from '@inkwell/shared/modules/shot-list';
import { collectStoryboard, createFrame, projectStoryboard, restoreStoryboard, setFrameAsset } from '@inkwell/shared/modules/storyboard';
import { parseFountain } from '@inkwell/shared/modules/transfer';

const docId = 'script';
const script = parseFountain('INT. KITCHEN - DAY\n\nAlice brews coffee.');
const source = shotSources(script);
const options = { numRuns: Number(process.env.FUZZ_RUNS ?? 150), seed: Number(process.env.FUZZ_SEED ?? 91731) };
const remote = Symbol('peer');
const sync = (target: Y.Doc, sender: Y.Doc) => Y.applyUpdate(target, Y.encodeStateAsUpdate(sender), remote);
const newDoc = () => new Y.Doc({ gcFilter: collectProductionGarbage });
const text = fc.stringMatching(/^[a-zA-Z][a-zA-Z0-9]{0,25}$/);
const createShot = (doc: Y.Doc) => anchorShot(doc, docId, source, [...source.printable.keys()].slice(1), () => false, { title: 'Wide' });

test('Mood Boards archiving and duplicating retain individually authored recovery fields, links and tombstones', () => {
  fc.assert(fc.property(text, fc.uuid(), fc.boolean(), (value, asset, undoFirst) => {
    const author = newDoc(), peer = newDoc(), restored = newDoc(), duplicate = newDoc();
    const writer = { writer: 'author', clock: 0 };
    const editor = { writer: 'peer', clock: 0 };
    const board = createMoodBoard(author, writer, 'References');
    const removed = addMoodCard(author, writer, board, 'image', 'Explicitly removed');
    updateMoodFields(author, writer, 'mbCards', removed, { exists: false });
    author.getText(moodText(removed, 'caption')).insert(0, 'Deleted card caption');
    const origin = Symbol('creation');
    const history = new Y.UndoManager(['mbBoards', 'mbCards'].map(name => author.getMap(name)), { trackedOrigins: new Set([origin]) });
    try {
      const linkedBoard = createMoodBoard(author, writer, 'With peer link', origin);
      const fields = ['assetId', 'alt', 'attribution', 'sourceUrl', 'caption'] as const;
      const ids = fields.map(field => addMoodCard(author, writer, board, 'image', field, origin));
      sync(peer, author);
      fields.forEach((field, index) => {
        const id = ids[index];
        if (field === 'assetId') expect(finishMoodUpload(peer, editor, id, moodUploadBasis(peer, id), asset)).toBe(true);
        else if (field === 'caption') peer.getText(moodText(id, field)).insert(0, value);
        else updateMoodFields(peer, editor, 'mbCards', id, { [field]: field === 'sourceUrl' ? 'https://example.test/' + value : value });
      });
      peer.getText(moodText(linkedBoard, 'description')).insert(0, 'Peer board description');
      addMoodLink(peer, editor, linkedBoard, { kind: 'location', id: asset }, value);
      if (undoFirst) history.undo();
      sync(author, peer);
      if (!undoFirst) history.undo();
      restoreMoodBoardsArchive(restored, JSON.parse(JSON.stringify(collectMoodBoards(author))));
      const copiedAsset = crypto.randomUUID();
      const recordIds = new Map<string, string>();
      duplicateMoodBoards(restored, duplicate, (id, allocated) => {
        if (allocated) recordIds.set(id, allocated);
        return recordIds.get(id)!;
      }, () => copiedAsset);

      for (const [doc, expectedAsset] of [[author, asset], [restored, asset], [duplicate, copiedAsset]] as const) {
        const projection = projectMoodBoards(doc);
        expect(projection.orphans).toHaveLength(5);
        for (const [field, expected] of [
          ['assetId', expectedAsset], ['alt', value], ['attribution', value],
          ['sourceUrl', 'https://example.test/' + value], ['caption', value],
        ]) {
          expect(projection.orphans).toContainEqual(expect.objectContaining({ exists: false, [field]: expected }));
        }
        expect(projection.recoveredLinks).toContainEqual(expect.objectContaining({ label: value }));
        expect(projection.recoveredDescriptions).toContainEqual(expect.objectContaining({ text: 'Peer board description' }));
        expect([...projection.byCard.values()]).toContainEqual(expect.objectContaining({
          exists: false, title: 'Explicitly removed', caption: 'Deleted card caption',
        }));
        expect(projection.boards[0].cards).toEqual([]);
        expect([...retainedAttachmentIds(doc, 'mbCards')]).toContain(expectedAsset);
      }
    } finally {
      history.destroy();
      [author, peer, restored, duplicate].forEach(doc => doc.destroy());
    }
  }), options);
});

test('archive restore and project duplication retain a frame link to a shot recovered only by a peer image and line reference', () => {
  fc.assert(fc.property(text, fc.uuid(), (caption, asset) => {
    const author = newDoc(), peer = newDoc(), restored = newDoc(), duplicate = newDoc();
    const history = new Y.UndoManager(shotMaps.map(name => author.getMap(name)));
    try {
      const shotId = createShot(author);
      sync(peer, author);
      const shot = projectShots(peer, docId, source).active[0];
      const ref = crypto.randomUUID(), image = crypto.randomUUID(), frameAsset = crypto.randomUUID();
      const position = positionBetween(null, null);
      writeFields(peer, docId, [
        ['shotRefFields', ref, 'exists', true], ['shotRefFields', ref, 'shotId', shotId],
        ['shotRefFields', ref, 'generation', shot.generation], ['shotRefFields', ref, 'lineId', shot.refs[0].lineId],
        ['shotRefFields', ref, 'position', position],
        ['shotImageFields', image, 'exists', true], ['shotImageFields', image, 'shotId', shotId],
        ['shotImageFields', image, 'assetId', asset], ['shotImageFields', image, 'position', position],
      ]);
      productionText(peer, 'shotImageAlt', docId, image)!.insert(0, 'Peer image description');
      const frameId = createFrame(peer, docId, shotId, { assetId: frameAsset });
      productionText(peer, 'frameCaption', docId, frameId)!.insert(0, caption);
      history.undo();
      sync(author, peer);

      function check(project: Y.Doc, scope: string, shotAsset: string, storyAsset: string) {
        const shots = projectShots(project, scope, source);
        expect(shots.active).toEqual([]);
        expect(shots.recovery).toHaveLength(1);
        const recovered = shots.recovery[0];
        expect(recovered.images).toContainEqual(expect.objectContaining({ assetId: shotAsset, alt: 'Peer image description' }));
        expect(recovered.refs).toContainEqual(expect.objectContaining({ lineId: shot.refs[0].lineId }));
        const story = projectStoryboard(project, scope, source);
        expect(story.active).toEqual([]);
        expect(story.recovery[0]).toMatchObject({ caption, assetId: storyAsset, shotId: recovered.id });
      }
      check(author, docId, asset, frameAsset);
      const shots = collectShots({ project: author, docId, script }, true)!;
      const frames = collectStoryboard({ project: author, docId, script }, true)!;

      const restoredContext = { project: restored, docId, script, inPlace: true, remapped: new Map<string, string>() };
      restoreShots(restoredContext, shots, 'replace');
      restoreStoryboard(restoredContext, frames, 'replace');
      check(restored, docId, asset, frameAsset);

      // The server's two duplication contributors share IDs from shotScopeIds.
      const duplicateScope = 'copy-script';
      const ids = [...shotScopeIds(author, docId)].map(id => [key(['shotFields', id]), crypto.randomUUID()] as const);
      const assetMap = new Map([[asset, crypto.randomUUID()], [frameAsset, crypto.randomUUID()]]);
      const assetCopy = (id: string) => assetMap.get(id)!;
      restoreShots({ project: duplicate, docId: duplicateScope, script, remapped: new Map(ids) }, shots, 'merge', {
        preserveSourceIds: true, asset: assetCopy,
      });
      restoreStoryboard({ project: duplicate, docId: duplicateScope, script, remapped: new Map(ids) }, frames, 'merge', { asset: assetCopy });
      check(duplicate, duplicateScope, assetCopy(asset), assetCopy(frameAsset));
    } finally {
      history.destroy();
      [author, peer, restored, duplicate].forEach(doc => doc.destroy());
    }
  }), options);
});

test('each peer-authored Storyboard frame field remains in recovery through restore and remapping', () => {
  fc.assert(fc.property(text, fc.uuid(), (value, asset) => {
    const author = newDoc(), peer = newDoc(), restored = newDoc(), duplicate = newDoc();
    const owner = createShot(author);
    const other = createShot(author);
    const history = new Y.UndoManager(author.getMap('frameFields'));
    try {
      const ids = Array.from({ length: 4 }, () => createFrame(author, docId, owner));
      sync(peer, author);
      productionText(peer, 'frameCaption', docId, ids[0])!.insert(0, value);
      productionText(peer, 'frameAlt', docId, ids[1])!.insert(0, value);
      const assetOp = projectStoryboard(peer, docId, source).frames.find(frame => frame.id === ids[2])!.assetOperation;
      setFrameAsset(peer, docId, ids[2], asset, undefined, assetOp, 1000);
      writeFields(peer, docId, [['frameFields', ids[3], 'shotId', other]]);
      history.undo();
      sync(author, peer);
      const context = { project: author, docId, script };
      const frames = collectStoryboard(context, true)!;
      const shots = collectShots(context, true)!;
      const restoredContext = { project: restored, docId, script, inPlace: true, remapped: new Map<string, string>() };
      restoreShots(restoredContext, shots, 'replace');
      restoreStoryboard(restoredContext, frames, 'replace');
      const copiedAsset = crypto.randomUUID();
      const copiedOwner = crypto.randomUUID();
      const duplicateContext = {
        project: duplicate, docId: 'duplicate-script', script,
        remapped: new Map([[key(['shotFields', other]), copiedOwner]]),
      };
      restoreShots(duplicateContext, shots, 'merge', { preserveSourceIds: true });
      restoreStoryboard(duplicateContext, frames, 'merge', { asset: () => copiedAsset });

      for (const [doc, scope, image, shot] of [
        [author, docId, asset, other], [restored, docId, asset, other],
        [duplicate, duplicateContext.docId, copiedAsset, copiedOwner],
      ] as const) {
        const projection = projectStoryboard(doc, scope, source);
        expect(projection.active).toEqual([]);
        expect(projection.recovery).toHaveLength(4);
        for (const record of [{ caption: value }, { alt: value }, { assetId: image }, { shotId: shot }]) {
          expect(projection.recovery).toContainEqual(expect.objectContaining({ incomplete: true, ...record }));
        }
      }
    } finally {
      history.destroy();
      [author, peer, restored, duplicate].forEach(doc => doc.destroy());
    }
  }), options);
});

test('Shot List recovers independent peer notes, title and attachment descriptions after restore and duplication', () => {
  fc.assert(fc.property(text, fc.boolean(), (value, undoFirst) => {
    const author = newDoc(), peer = newDoc(), restored = newDoc(), duplicate = newDoc();
    const origin = Symbol('creation');
    const history = new Y.UndoManager(shotMaps.map(name => author.getMap(name)), { trackedOrigins: new Set([origin]) });
    try {
      const [notesId, titleId, ownerId] = Array.from({ length: 3 }, () =>
        anchorShot(author, docId, source, [...source.printable.keys()].slice(1), () => false, { title: 'Created shot' }, origin));
      const imageId = crypto.randomUUID();
      writeFields(author, docId, [
        ['shotImageFields', imageId, 'exists', true], ['shotImageFields', imageId, 'shotId', ownerId],
        ['shotImageFields', imageId, 'assetId', crypto.randomUUID()],
        ['shotImageFields', imageId, 'position', positionBetween(null, null)],
      ], origin);
      sync(peer, author);
      productionText(peer, 'shotNotes', docId, notesId)!.insert(0, value);
      writeFields(peer, docId, [['shotFields', titleId, 'title', value]]);
      productionText(peer, 'shotImageAlt', docId, imageId)!.insert(0, value);
      if (undoFirst) history.undo();
      sync(author, peer);
      if (!undoFirst) history.undo();
      const snapshot = collectShots({ project: author, docId, script }, true)!;
      restoreShots({ project: restored, docId, script, inPlace: true }, snapshot, 'replace');
      const copyScope = 'copy-script';
      const remapped = new Map([...shotScopeIds(author, docId)].map(id => [key(['shotFields', id]), crypto.randomUUID()]));
      restoreShots({ project: duplicate, docId: copyScope, script, remapped }, snapshot, 'merge', { preserveSourceIds: true });
      for (const [doc, scope] of [[author, docId], [restored, docId], [duplicate, copyScope]] as const) {
        const projection = projectShots(doc, scope, source);
        expect(projection.active).toEqual([]);
        expect(projection.recovery).toContainEqual(expect.objectContaining({ notes: value }));
        expect(projection.recovery).toContainEqual(expect.objectContaining({ title: value }));
        expect(projection.recoveryText).toContainEqual(expect.objectContaining({ text: value }));
      }
    } finally {
      history.destroy();
      [author, peer, restored, duplicate].forEach(doc => doc.destroy());
    }
  }), options);
});
