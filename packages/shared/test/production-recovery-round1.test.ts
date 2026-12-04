import fc from 'fast-check';
import { expect, test } from 'vitest';
import * as Y from 'yjs';
import { collectProductionGarbage, retainedAttachmentIds } from '@inkwell/shared/kernel';
import { addSheetRow, collectCallSheets, createCallSheet, draftDigest, projectCallSheets, sheetText } from '@inkwell/shared/modules/call-sheets';
import { addContactRecord, collectContacts, contactText, projectContacts } from '@inkwell/shared/modules/contacts';
import {
  addMoodCard, collectMoodBoards, createMoodBoard, finishMoodUpload, moodText, moodUploadBasis,
  projectMoodBoards, updateMoodFields,
} from '@inkwell/shared/modules/moodboards';
import { collectSchedule, createSchedule, createShootDay, projectSchedule, scheduleNoteRoot } from '@inkwell/shared/modules/shooting-schedule';

const runs = { numRuns: Number(process.env.FUZZ_RUNS ?? 75) };
const writer = (name = 'writer') => ({ writer: name, clock: 0 });

test('undo of creation leaves peer text in the production recovery projections', () => {
  fc.assert(fc.property(fc.string({ minLength: 1, maxLength: 60 }), fc.boolean(), (text, undoBeforeSync) => {
    const local = new Y.Doc(), peer = new Y.Doc();
    const replica = writer();
    const board = createMoodBoard(local, replica, 'References');
    const schedule = createSchedule(local, replica, 'Schedule', []);
    const day = createShootDay(local, replica, schedule, 'Day 1', 'UTC');
    const sheet = createCallSheet(local, replica, projectSchedule(local).days[0]);
    const undo = new Y.UndoManager(['mbCards', 'ctPeople', 'scDays', 'csRecipients'].map(root => local.getMap(root)));
    try {
      const card = addMoodCard(local, replica, board, 'image', 'Photo');
      const person = addContactRecord(local, replica, 'ctPeople', { displayName: 'Casey' });
      const lostDay = createShootDay(local, replica, schedule, 'Day 2', 'UTC');
      const recipient = addSheetRow(local, replica, sheet, 'csRecipients', { displayName: 'Casey' });
      Y.applyUpdate(peer, Y.encodeStateAsUpdate(local));
      for (const root of [moodText(card, 'caption'), contactText(person), scheduleNoteRoot(lostDay), sheetText(recipient, 'instructions')]) {
        peer.getText(root).insert(0, text);
      }
      if (undoBeforeSync) undo.undo();
      Y.applyUpdate(local, Y.encodeStateAsUpdate(peer));
      if (!undoBeforeSync) undo.undo();
      Y.applyUpdate(peer, Y.encodeStateAsUpdate(local));
      for (const doc of [local, peer]) {
        expect(projectMoodBoards(doc).orphans).toEqual([expect.objectContaining({ id: card, caption: text })]);
        expect(projectContacts(doc).recoveryText).toContainEqual({ root: contactText(person), text });
        expect(projectSchedule(doc).recoveryText).toContainEqual({ root: scheduleNoteRoot(lostDay), text });
        expect(projectCallSheets(doc).recoveryText).toContainEqual({ root: sheetText(recipient, 'instructions'), text });
        expect(projectSchedule(doc).days.some(row => row.id === day)).toBe(true);
      }
    } finally { undo.destroy(); local.destroy(); peer.destroy(); }
  }), runs);
});

test('conditional completion retains the newer attachment before and after sync', () => {
  fc.assert(fc.property(fc.uuid(), fc.uuid(), fc.boolean(), fc.nat(10_000), (replacement, upload, syncFirst, clock) => {
    const local = new Y.Doc(), peer = new Y.Doc();
    try {
      const replica = writer('upload');
      const board = createMoodBoard(local, replica, 'References');
      const card = addMoodCard(local, replica, board, 'image', 'Photo');
      const basis = moodUploadBasis(local, card);
      Y.applyUpdate(peer, Y.encodeStateAsUpdate(local));
      updateMoodFields(peer, writer('editor'), 'mbCards', card, { assetId: replacement });
      if (syncFirst) Y.applyUpdate(local, Y.encodeStateAsUpdate(peer));
      replica.clock += clock;
      expect(finishMoodUpload(local, replica, card, basis, upload)).toBe(true);
      Y.applyUpdate(local, Y.encodeStateAsUpdate(peer));
      Y.applyUpdate(peer, Y.encodeStateAsUpdate(local));
      for (const doc of [local, peer]) {
        expect(projectMoodBoards(doc).byCard.get(card)).toMatchObject({ assetId: replacement, conflicts: ['assetId'] });
      }
    } finally { local.destroy(); peer.destroy(); }
  }), runs);
});

test('asset history retains all attachments after supersession, undo and snapshot reload', () => {
  fc.assert(fc.property(fc.uniqueArray(fc.uuid(), { minLength: 1, maxLength: 10 }), fc.nat(), (assets, count) => {
    const doc = new Y.Doc({ gcFilter: collectProductionGarbage });
    const restored = new Y.Doc({ gcFilter: collectProductionGarbage });
    const replica = writer();
    const board = createMoodBoard(doc, replica, 'References');
    const card = addMoodCard(doc, replica, board, 'image', 'Photo');
    const undo = new Y.UndoManager(doc.getMap('mbCards'), { captureTimeout: 0 });
    try {
      for (const assetId of assets) updateMoodFields(doc, replica, 'mbCards', card, { assetId });
      for (let i = 0; i < count % (assets.length + 1); i++) undo.undo();
      Y.applyUpdate(restored, Y.encodeStateAsUpdate(doc));
      expect(new Set(retainedAttachmentIds(restored, 'mbCards'))).toEqual(new Set(assets));
    } finally { undo.destroy(); doc.destroy(); restored.destroy(); }
  }), runs);
});

test('Call Sheets approval versions differ after a shared text ABA and match across replicas', async () => {
  const local = new Y.Doc(), peer = new Y.Doc();
  try {
    const replica = writer();
    const schedule = createSchedule(local, replica, 'Schedule', []);
    createShootDay(local, replica, schedule, 'Day 1', 'UTC');
    const sheet = createCallSheet(local, replica, projectSchedule(local).days[0]);
    const notices = local.getText(sheetText(sheet, 'notices'));
    notices.insert(0, 'A');
    const previous = await draftDigest(projectCallSheets(local).sheets[0]);
    for (const value of ['B', 'A']) local.transact(() => { notices.delete(0, 1); notices.insert(0, value); });
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(local));
    expect(projectCallSheets(peer).sheets[0].notices).toBe('A');
    const current = await draftDigest(projectCallSheets(peer).sheets[0]);
    expect(current).not.toBe(previous);
    expect(await draftDigest(projectCallSheets(local).sheets[0])).toBe(current);
  } finally { local.destroy(); peer.destroy(); }
});

test.each([
  ['mbCards', collectMoodBoards],
  ['csRecipients', collectCallSheets],
  ['ctPeople', collectContacts],
  ['scDays', collectSchedule],
] as const)('archive collection rejects serialized sequence data under %s', (root, collect) => {
  const malformed = new Y.Doc(), stored = new Y.Doc();
  try {
    malformed.getArray(root).push(['Wrong root type']);
    Y.applyUpdate(stored, Y.encodeStateAsUpdate(malformed));
    expect(() => collect(stored)).toThrow(/repair/i);
  } finally { malformed.destroy(); stored.destroy(); }
});
