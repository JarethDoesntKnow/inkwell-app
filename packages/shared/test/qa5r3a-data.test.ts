import fc from 'fast-check';
import { expect, test } from 'vitest';
import * as Y from 'yjs';
import {
  addSheetRow, collectCallSheets, createCallSheet, dayDiff, duplicateCallSheets, editCallSheet,
  projectCallSheets, publicCallSheet, refreshCallSheet, restoreCallSheetArchive,
} from '@inkwell/shared/modules/call-sheets';
import {
  addScheduleScene, createSchedule, createShootDay, duplicateSchedule, projectSchedule,
} from '@inkwell/shared/modules/shooting-schedule';
import { parseFountain } from '@inkwell/shared/modules/transfer';

const options = { numRuns: Number(process.env.FUZZ_RUNS || 150), seed: Number(process.env.FUZZ_SEED || 91731) };
const replica = (writer: string) => ({ writer, clock: 0 });
const sheet = (doc: Y.Doc) => projectCallSheets(doc).sheets[0];
const localTime = (minute: number) => ({ minute, dayOffset: 0, fold: null });

test('competing general call, contact snapshots and public approvals survive archive restore and resolve independently', () => {
  fc.assert(fc.property(fc.integer({ min: 1, max: 1438 }), fc.boolean(), fc.boolean(), (minute, different, reverse) => {
    const docs = Array.from({ length: 5 }, () => new Y.Doc());
    const [base, left, right, merged, restored] = docs;
    try {
      const owner = replica('qa5r3a-owner');
      const board = createSchedule(base, owner, 'Main', []);
      createShootDay(base, owner, board, 'Stage', 'UTC', undefined, { date: '2026-11-01' });
      const day = projectSchedule(base).days[0];
      const id = createCallSheet(base, owner, day);
      const recipient = addSheetRow(base, owner, id, 'csRecipients', { displayName: 'Crew', call: localTime(0) });
      const contact = addSheetRow(base, owner, id, 'csPublicContacts', { label: 'Dispatch', phone: '100' });
      const baseline = Y.encodeStateAsUpdate(base);
      for (const doc of [left, right, merged]) Y.applyUpdate(doc, baseline);

      function accept(doc: Y.Doc, writer: string, value: number) {
        const phone = String(value);
        editCallSheet(doc, replica(writer), [
          ['csSheets', id, 'generalCall', localTime(value)],
          ['csRecipients', recipient, 'contactSnapshotHash', 'snapshot-' + value],
          ['csPublicContacts', contact, 'phone', phone],
          ['csPublicContacts', contact, 'approved', true],
          ['csPublicContacts', contact, 'approval', { label: 'Dispatch', phone, email: '' }],
        ]);
      }
      const winner = minute + Number(different);
      accept(left, 'left', minute);
      accept(right, 'right', winner);
      for (const doc of reverse ? [right, left] : [left, right]) {
        Y.applyUpdate(merged, Y.encodeStateAsUpdate(doc));
      }
      const archived = collectCallSheets(merged);
      restoreCallSheetArchive(restored, archived);
      expect(collectCallSheets(restored)).toEqual(archived);
      expect(sheet(restored)).toEqual(sheet(merged));
      const conflicts = () => sheet(restored).warnings.filter(warning => warning.startsWith('Conflicting concurrent'));
      expect(conflicts()).toHaveLength(different ? 3 : 0);
      expect(sheet(restored).recipients[0]).toMatchObject({ id: recipient, call: localTime(0), contactSnapshotHash: 'snapshot-' + winner });
      expect(publicCallSheet(sheet(restored), null, null)?.contacts).toMatchObject([{ phone: String(winner) }]);

      const liveDay = { ...day, generalCall: localTime(winner) };
      expect(dayDiff(sheet(restored), liveDay)).toMatchObject({ callChanged: false, callConflict: different });
      refreshCallSheet(restored, owner, sheet(restored), liveDay, { source: false, call: true, newCast: false });
      expect(conflicts()).toHaveLength(different ? 2 : 0);
      editCallSheet(restored, owner, [['csPublicContacts', contact, 'phone', 'unreviewed']]);
      expect(publicCallSheet(sheet(restored), null, null)?.contacts).toEqual([]);
      accept(restored, 'reviewer', winner);
      expect(conflicts()).toEqual([]);
    } finally {
      docs.forEach(doc => doc.destroy());
    }
  }), options);
});

test('duplication remaps a deleted script consistently across the draft and its orphaned schedule strip', () => {
  const original = new Y.Doc();
  const copy = new Y.Doc();
  try {
    const owner = replica('qa5r3a-owner');
    const docId = 'deleted-script';
    const script = parseFountain('INT. STAGE - DAY\n\nThe crew waits.');
    const sources = new Map([[docId, { name: 'Coverage', script }]]);
    const boardId = createSchedule(original, owner, 'Main', [docId]);
    const dayId = createShootDay(original, owner, boardId, 'Stage', 'UTC');
    const board = projectSchedule(original, sources).boards[0];
    addScheduleScene(original, owner, board, board.available[0], dayId, null);
    createCallSheet(original, owner, projectSchedule(original, sources).days[0]);

    const deletedSources = new Map([[docId, { name: 'Coverage', gone: true }]]);
    const deletedDay = projectSchedule(original, deletedSources).days[0];
    expect(dayDiff(sheet(original), deletedDay).stale).toBe(true);
    const scheduleIds = new Map<string, string>();
    // builder: Both contributors now receive the duplication's orphan document allocator.
    const orphanIds = new Map<string, string>();
    const remapOrphan = (id: string) => {
      if (!orphanIds.has(id)) orphanIds.set(id, crypto.randomUUID());
      return orphanIds.get(id)!;
    };
    duplicateSchedule(original, copy, new Map(), (from, to) => scheduleIds.set(from, to), remapOrphan);
    duplicateCallSheets(original, copy, new Map(), id => scheduleIds.get(id)!, [deletedDay], remapOrphan);

    const copiedDay = projectSchedule(copy).days[0];
    const [snapshot] = sheet(copy).source.scenes;
    const strip = copiedDay.strips.find(row => row.id === snapshot.stripId);
    expect(strip?.ref?.docId).not.toBe(docId);
    expect(dayDiff(sheet(copy), copiedDay).stale).toBe(true);
    expect(snapshot.docId).toBe(strip?.ref?.docId);
  } finally {
    original.destroy();
    copy.destroy();
  }
});
