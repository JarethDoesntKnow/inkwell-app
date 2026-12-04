import { expect, test } from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import { tupleKey } from '@inkwell/shared/kernel';
import {
  addSheetRow, collectCallSheets, createCallSheet, dayDiff, daySource, duplicateCallSheets,
  editCallSheet, projectCallSheets, publicCallSheet, refreshCallSheet, restoreCallSheetArchive, sheetText,
} from '@inkwell/shared/modules/call-sheets';
import { createSchedule, createShootDay, duplicateSchedule, editSchedule, projectSchedule } from '@inkwell/shared/modules/shooting-schedule';

const options = { numRuns: Number(process.env.FUZZ_RUNS || 150), seed: Number(process.env.FUZZ_SEED || 670881) };
const writer = (name: string) => ({ writer: name, clock: 0 });
const sheet = (doc: Y.Doc) => projectCallSheets(doc).sheets[0];
const day = (doc: Y.Doc) => projectSchedule(doc).days[0];
const midnight = { minute: 0, dayOffset: -1, fold: null };

function fixture(doc: Y.Doc) {
  const author = writer('owner');
  const schedule = createSchedule(doc, author, 'QA schedule', []);
  const dayId = createShootDay(doc, author, schedule, 'Stage', 'America/Toronto', undefined, {
    date: '2026-11-01', generalCall: midnight,
  });
  return { author, dayId, sheetId: createCallSheet(doc, author, day(doc)) };
}

test('atomic refresh, disconnected overrides, archive history and tied recipient order survive together', () => {
  fc.assert(fc.property(fc.string({ maxLength: 75 }), fc.uuid(), fc.boolean(), (instructions, contactId, refreshFirst) => {
    const doc = new Y.Doc(), offline = new Y.Doc(), merged = new Y.Doc(), restored = new Y.Doc(), duplicate = new Y.Doc();
    try {
      const { author, dayId, sheetId } = fixture(doc);
      const first = addSheetRow(doc, author, sheetId, 'csRecipients', { displayName: 'Same name', job: 'First' });
      const second = addSheetRow(doc, author, sheetId, 'csRecipients', { displayName: 'Same name', job: 'Second' });
      editCallSheet(doc, author, [['csRecipients', second, 'placement', sheet(doc).recipients[0].placement]]);
      const originalOrder = sheet(doc).recipients.map(row => row.job);
      const original = Y.encodeStateAsUpdate(doc), vector = Y.encodeStateVector(doc);
      Y.applyUpdate(offline, original);
      Y.applyUpdate(merged, original);
      editSchedule(doc, author, [['scDays', dayId, 'label', 'Stage moved'], ['scDays', dayId, 'unit', 'Second unit']]);
      expect(dayDiff(sheet(doc), day(doc)).changes).toEqual(['unit', 'dayLabel']);
      const observed: unknown[] = [];
      const sourceChanged = () => observed.push(sheet(doc).source);
      doc.getMap('csSheets').observe(sourceChanged);
      refreshCallSheet(doc, author, sheet(doc), day(doc), { source: true, call: false, newCast: false });
      doc.getMap('csSheets').unobserve(sourceChanged);
      expect(observed).toEqual([daySource(day(doc))]);

      const call = { minute: 90, dayOffset: 0, fold: 'later' };
      editCallSheet(offline, writer('offline'), [
        ['csRecipients', second, 'contactId', contactId], ['csRecipients', second, 'call', call],
      ]);
      offline.getText(sheetText(second, 'instructions')).insert(0, instructions);
      const changes = [Y.encodeStateAsUpdate(doc, vector), Y.encodeStateAsUpdate(offline, vector)];
      if (!refreshFirst) changes.reverse();
      changes.forEach(update => Y.applyUpdate(merged, update));
      expect(sheet(merged).recipients.find(row => row.id === second)).toMatchObject({ contactId, call, instructions });
      expect(dayDiff(sheet(merged), day(merged)).stale).toBe(false);
      expect(publicCallSheet(sheet(merged), null, first)?.recipient?.calls.call).toBe('00:00 · day -1 (general call)');
      expect(publicCallSheet(sheet(merged), null, second)?.recipient?.calls.call).toBe('01:30 · later occurrence');

      const archive = JSON.parse(JSON.stringify(collectCallSheets(merged)));
      restoreCallSheetArchive(restored, archive);
      expect(sheet(restored)).toEqual(sheet(merged));
      expect(collectCallSheets(restored).rows).toEqual(expect.arrayContaining(archive.rows));
      const { remap } = duplicateCallSheets(restored, duplicate, new Map(), id => 'copy-' + id);
      expect(sheet(duplicate).recipients.map(row => row.job)).toEqual(originalOrder);
      expect(sheet(duplicate).recipients.find(row => row.id === remap(second))).toMatchObject({ contactId, call, instructions });
      expect(sheet(duplicate).recipients.map(row => row.id)).not.toContain(second);
      restoreCallSheetArchive(restored, { version: 1, rows: [], texts: [] });
      expect(projectCallSheets(restored).sheets).toEqual([]);
    } finally {
      [doc, offline, merged, restored, duplicate].forEach(item => item.destroy());
    }
  }), options);
}, 120_000);

test('a copied current draft stays current against its copied schedule', () => {
  const doc = new Y.Doc(), copy = new Y.Doc();
  try {
    fixture(doc);
    expect(dayDiff(sheet(doc), day(doc)).stale).toBe(false);
    const ids = new Map<string, string>();
    duplicateSchedule(doc, copy, new Map(), (before, after) => ids.set(before, after));
    duplicateCallSheets(doc, copy, new Map(), id => ids.get(id)!);
    expect(dayDiff(sheet(copy), day(copy))).toMatchObject({ stale: false, changes: [], callChanged: false });
  } finally { doc.destroy(); copy.destroy(); }
});

test('simultaneous missing-cast refreshes surface a duplicate for review or converge to one suggestion', () => {
  const doc = new Y.Doc(), peer = new Y.Doc();
  try {
    fixture(doc);
    const currentDay = day(doc);
    // builder: Projected cast also carries contributing strip IDs, even when the fixture has no strips.
    currentDay.totals.cast.push({ key: 'mia', name: 'Mia', characterId: 'mia-id', stripIds: [] });
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
    for (const [index, replica] of [doc, peer].entries()) {
      refreshCallSheet(replica, writer('refresh-' + index), sheet(replica), currentDay, { source: true, call: false, newCast: true });
    }
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer));
    const projected = sheet(doc);
    const matches = projected.recipients.filter(row => row.characterIds.includes('mia-id'));
    expect(matches.length === 1 || projected.warnings.some(warning => /duplicate|same character/i.test(warning))).toBe(true);
  } finally { doc.destroy(); peer.destroy(); }
});

test('approval binds to exact public contact values across concurrent updates', () => {
  const doc = new Y.Doc(), peer = new Y.Doc();
  try {
    const { author, sheetId } = fixture(doc);
    const id = addSheetRow(doc, author, sheetId, 'csPublicContacts', { label: 'Dispatch', phone: 'PUBLIC-PHONE' });
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
    editCallSheet(doc, author, [
      ['csPublicContacts', id, 'approved', true],
      ['csPublicContacts', id, 'approval', { label: 'Dispatch', phone: 'PUBLIC-PHONE', email: '' }],
    ]);
    const key = tupleKey([id, 'phone', crypto.randomUUID()]);
    peer.getMap('csPublicContacts').set(key, { v: 'UNAPPROVED-PHONE', writer: 'peer', t: 100 });
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer));
    expect(sheet(doc).publicContacts[0]).toMatchObject({ phone: 'UNAPPROVED-PHONE', approved: false });
    expect(publicCallSheet(sheet(doc), 1, null)?.contacts).toEqual([]);
  } finally { doc.destroy(); peer.destroy(); }
});
