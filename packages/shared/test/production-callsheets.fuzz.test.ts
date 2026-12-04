import { expect, test } from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import { applyOfflineReplay, canonicalJson, extractOfflineReplay, tupleKey, type Replica } from '@inkwell/shared/kernel';
import {
  addSheetRow, callSheetCsv, callSheetLines, callSheetMaps, callSheetRestoreScope, collectCallSheets, createCallSheet, dayDiff, daySource, duplicateCallSheets, legacyDayHash,
  editCallSheet, formatSheetTime, isWeather, projectCallSheets, publicCallSheet, publicContactBasis, refreshCallSheet, restoreCallSheetArchive, sheetText, timeError, type WeatherSnapshot,
} from '@inkwell/shared/modules/call-sheets';
import { addScheduleScene, collectSchedule, createSchedule, createShootDay, duplicateSchedule, editSchedule, projectSchedule,
  restoreScheduleArchive } from '@inkwell/shared/modules/shooting-schedule';
import { textHash } from '@inkwell/shared/modules/breakdown';
import { parseFountain } from '@inkwell/shared/modules/transfer';

// Pre-QA stress seeds: 91731, 1028467, 4109473, 8675309.
const options = { numRuns: Number(process.env.FUZZ_RUNS || 150), ...(process.env.FUZZ_SEED ? { seed: Number(process.env.FUZZ_SEED) } : {}) };
const replica = (): Replica => ({ writer: crypto.randomUUID(), clock: 0 });
const time = fc.record({ minute: fc.integer({ min: 0, max: 1439 }), dayOffset: fc.integer({ min: -1, max: 7 }),
  fold: fc.constantFrom(null, 'earlier' as const, 'later' as const) });

function fixture() {
  const doc = new Y.Doc(), writer = replica();
  const schedule = createSchedule(doc, writer, 'Production', []);
  const dayId = createShootDay(doc, writer, schedule, 'Day one', 'America/Toronto', undefined, {
    date: '2026-11-01', generalCall: { minute: 420, dayOffset: 0, fold: null },
  });
  const day = () => projectSchedule(doc).days[0];
  const id = createCallSheet(doc, writer, day());
  const current = () => projectCallSheets(doc).sheets[0];
  return { doc, writer, id, dayId, day, current };
}

test('offline drafts keep independent fields, refresh, notes and stable row links', () => {
  fc.assert(fc.property(fc.string({ maxLength: 120 }), time, fc.boolean(), (title, call, first) => {
    const { doc, writer, dayId, id, day, current } = fixture(), peer = new Y.Doc();
    try {
      const row = addSheetRow(doc, writer, id, 'csRecipients', { displayName: 'Cast A' });
      Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
      editSchedule(doc, writer, [['scDays', dayId, 'label', 'Revised day']]);
      expect(dayDiff(current(), day()).stale).toBe(true);
      refreshCallSheet(doc, writer, current(), day(), { source: true, call: false, newCast: true });
      editCallSheet(doc, writer, [['csSheets', id, 'title', title]]);
      editCallSheet(peer, replica(), [['csRecipients', row, 'call', call], ['csRecipients', row, 'contactId', '__proto__']]);
      peer.getText(sheetText(row, 'instructions')).insert(0, 'Use south gate');
      const a = Y.encodeStateAsUpdate(doc), b = Y.encodeStateAsUpdate(peer);
      if (first) { Y.applyUpdate(doc, b); Y.applyUpdate(peer, a); }
      else { Y.applyUpdate(peer, a); Y.applyUpdate(doc, b); }
      expect(projectCallSheets(peer)).toEqual(projectCallSheets(doc));
      expect(current().recipients[0]).toMatchObject({ id: row, call, contactId: '__proto__', instructions: 'Use south gate' });
      expect(current()).toMatchObject({ title, source: { dayLabel: 'Revised day' } });
      expect(dayDiff(current(), day()).stale).toBe(false);
    } finally { peer.destroy(); doc.destroy(); }
  }), options);
});

test('concurrent cast suggestions converge with stable rows and clear warnings after resolution', () => {
  fc.assert(fc.property(fc.uniqueArray(fc.uuid(), { minLength: 1, maxLength: 5 }), fc.boolean(), fc.constantFrom('linked', 'unlinked', 'mixed'),
    (characters, reverse, kind) => {
      const { doc, writer, day, current } = fixture(), peer = new Y.Doc();
      try {
        Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
        for (const [replicaDoc, other] of [[doc, false], [peer, true]] as const) {
          const shoot = day();
          const linked = kind === 'linked' || (kind === 'mixed' && !other);
          shoot.totals.cast = characters.map(key => ({
            key, name: other ? key.toUpperCase() : key, characterId: linked ? key : null, stripIds: [],
          }));
          refreshCallSheet(replicaDoc, replica(), projectCallSheets(replicaDoc).sheets[0], shoot,
            { source: true, call: false, newCast: true });
        }
        const left = Y.encodeStateAsUpdate(doc), right = Y.encodeStateAsUpdate(peer);
        if (reverse) {
          Y.applyUpdate(peer, left);
          Y.applyUpdate(doc, right);
        } else {
          Y.applyUpdate(doc, right);
          Y.applyUpdate(peer, left);
        }
        expect(projectCallSheets(doc)).toEqual(projectCallSheets(peer));
        expect(current().recipients).toHaveLength(characters.length * 2);
        expect(current().warnings.filter(warning => warning.startsWith('Duplicate'))).toHaveLength(characters.length);
        editCallSheet(doc, writer, characters.map(name => [
          'csRecipients', current().recipients.find(row => row.job === name)!.id, 'exists', false,
        ]));
        expect(current().recipients).toHaveLength(characters.length);
        expect(current().warnings.some(warning => warning.startsWith('Duplicate'))).toBe(false);
      } finally { peer.destroy(); doc.destroy(); }
    }), options);
});

test('accepted weather and source snapshots warn on distinct concurrent heads until reviewed', () => {
  fc.assert(fc.property(fc.integer({ min: -40, max: 40 }), fc.boolean(), fc.boolean(), (lowC, differ, reverse) => {
    const { doc, writer, id, day, current } = fixture(), peer = new Y.Doc();
    try {
      Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
      const forecast: WeatherSnapshot = {
        source: 'provider', provider: 'test', observedAt: null, fetchedAt: '2026-11-01T08:00:00.000Z',
        forecastDate: '2026-11-01', timezone: 'America/Toronto', summary: 'Cloudy',
        lowC, highC: lowC + 1, precipProbability: null, windKph: null, attribution: 'Test weather', stale: false,
      };
      const accept = (target: Y.Doc, actor: Replica, weather: WeatherSnapshot, unit: string) => {
        editCallSheet(target, actor, [
          ['csSheets', id, 'weather', weather],
          ['csSheets', id, 'source', daySource({ ...day(), unit })],
        ]);
      };
      accept(doc, writer, forecast, 'Main unit');
      accept(peer, replica(), { ...forecast, summary: differ ? 'Rain' : forecast.summary }, differ ? 'Second unit' : 'Main unit');
      const left = Y.encodeStateAsUpdate(doc), right = Y.encodeStateAsUpdate(peer);
      if (reverse) {
        Y.applyUpdate(peer, left);
        Y.applyUpdate(doc, right);
      } else {
        Y.applyUpdate(doc, right);
        Y.applyUpdate(peer, left);
      }
      expect(projectCallSheets(doc)).toEqual(projectCallSheets(peer));
      const conflicts = () => current().warnings.filter(warning => warning.startsWith('Conflicting concurrent'));
      expect(conflicts()).toHaveLength(differ ? 2 : 0);
      if (differ) {
        const restored = new Y.Doc();
        try {
          restoreCallSheetArchive(restored, collectCallSheets(doc));
          expect(projectCallSheets(restored)).toEqual(projectCallSheets(doc));
        } finally { restored.destroy(); }
      }
      const liveDay = { ...day(), unit: current().source.unit };
      expect(dayDiff(current(), liveDay)).toMatchObject({ stale: false, sourceConflict: differ });
      refreshCallSheet(doc, writer, current(), liveDay, { source: true, call: false, newCast: false });
      expect(conflicts()).toHaveLength(differ ? 1 : 0);
      editCallSheet(doc, writer, [['csSheets', id, 'weather', forecast]]);
      expect(conflicts()).toEqual([]);
    } finally { doc.destroy(); peer.destroy(); }
  }), options);
});

test.each([false, true])('copy and archive preserve source freshness, legacy=%s', legacy => {
  const { doc, writer, id, dayId, day, current } = fixture(), copy = new Y.Doc(), restored = new Y.Doc();
  try {
    const original = daySource(day());
    if (legacy) editCallSheet(doc, writer, [['csSheets', id, 'source', { ...original, sourceHash: legacyDayHash(day()) }]]);
    expect(dayDiff(current(), day()).stale).toBe(false);
    const before = collectCallSheets(doc);
    const duplicate = () => {
      const ids = new Map<string, string>();
      copy.transact(() => {
        duplicateSchedule(doc, copy, new Map(), (from, to) => ids.set(from, to));
        duplicateCallSheets(doc, copy, new Map(), id => ids.get(id)!);
      });
    };
    duplicate();
    const copied = () => projectCallSheets(copy).sheets[0];
    const copiedDay = () => projectSchedule(copy).days[0];
    expect(dayDiff(copied(), copiedDay()).stale).toBe(false);
    expect(copied().dayId).not.toBe(current().dayId);
    expect(copied().source.sourceHash).toBe(original.sourceHash);

    // A change to the call time alters the hashed facts without changing any snapshot field in the diff.
    editSchedule(doc, writer, [['scDays', dayId, 'generalCall', { minute: 480, dayOffset: 0, fold: null }]]);
    expect(dayDiff(current(), day())).toMatchObject({ stale: true, changes: [] });
    const staleCopy = new Y.Doc();
    try {
      const ids = new Map<string, string>();
      duplicateSchedule(doc, staleCopy, new Map(), (from, to) => ids.set(from, to));
      duplicateCallSheets(doc, staleCopy, new Map(), id => ids.get(id)!);
      expect(dayDiff(projectCallSheets(staleCopy).sheets[0], projectSchedule(staleCopy).days[0]))
        .toMatchObject({ stale: true, changes: [] });
    } finally { staleCopy.destroy(); }
    restoreCallSheetArchive(restored, before);
    expect(collectCallSheets(restored)).toEqual(before);
    expect(dayDiff(projectCallSheets(restored).sheets[0], day()).stale).toBe(true);
  } finally { copy.destroy(); restored.destroy(); doc.destroy(); }
});

test('day fingerprints survive reordered archives, catalog discovery and project remapping', () => {
  const scripts = [
    parseFountain('INT. STAGE - DAY\n\nMAYA\nReady.\n\nSAM\nRoll.'),
    parseFountain('EXT. LOT - NIGHT\n\nJONAS\nCut.'),
  ];
  fc.assert(fc.property(time, fc.constantFrom('legacy', 'v2', 'v3'), fc.boolean(), fc.uuid(),
    (generalCall, version, reverse, newDocId) => {
      const base = new Y.Doc(), restored = new Y.Doc(), copy = new Y.Doc(), writer = replica();
      try {
        const entries = scripts.map((script, i) => ['script-' + i, { name: 'Script ' + i, script }] as const);
        const sources = new Map(entries);
        const schedule = createSchedule(base, writer, 'Production', [...sources.keys()]);
        const dayId = createShootDay(base, writer, schedule, 'Stage', 'America/Toronto', undefined,
          { date: '2026-11-01', generalCall });
        const board = projectSchedule(base, sources).boards[0];
        const strips = board.available.map(scene => addScheduleScene(base, writer, board, scene, dayId, null));
        const before = projectSchedule(base, sources).days[0];
        const id = createCallSheet(base, writer, before);
        const { sourceHash, ...snapshot } = daySource(before);
        if (version !== 'v3') {
          const hash = version === 'legacy' ? legacyDayHash(before) :
            'v2:' + textHash(canonicalJson(snapshot)) + ':' + sourceHash.split(':')[2];
          editCallSheet(base, writer, [['csSheets', id, 'source', { ...snapshot, sourceHash: hash }]]);
        }

        const scheduleArchive = collectSchedule(base);
        const sheetArchive = collectCallSheets(base);
        if (reverse) {
          scheduleArchive.rows.reverse();
          sheetArchive.rows.reverse();
          entries.reverse();
        }
        restoreScheduleArchive(restored, scheduleArchive);
        restoreCallSheetArchive(restored, sheetArchive);
        restored.getMap('characters').set('auto-character:MAYA', { id: 'auto-character:MAYA', name: 'MAYA' });
        const loaded = projectSchedule(restored, new Map(entries)).days[0];
        expect(loaded.totals.cast.find(member => member.name === 'MAYA')?.characterId).toBe('auto-character:MAYA');
        const reordered = { ...loaded, totals: { ...loaded.totals, cast: [...loaded.totals.cast].reverse() } };
        expect(daySource(reordered).sourceHash).toBe(sourceHash);
        expect(dayDiff(projectCallSheets(restored).sheets[0], reordered)).toMatchObject({ changes: [], stale: false });

        const docs = new Map(entries.map(([id]) => [id, newDocId + id]));
        const ids = new Map<string, string>();
        duplicateSchedule(restored, copy, docs, (from, to) => ids.set(from, to));
        duplicateCallSheets(restored, copy, docs, id => ids.get(id)!, [loaded]);
        const remapped = projectSchedule(copy, new Map(entries.map(([id, source]) => [docs.get(id)!, source]))).days[0];
        const copied = projectCallSheets(copy).sheets[0];
        expect(remapped.strips.map(strip => strip.id)).toEqual(before.strips.map(strip => ids.get(strip.id)));
        expect(daySource(remapped).sourceHash).toBe(sourceHash);
        expect(copied.source.sourceHash).toBe(sourceHash);
        expect(dayDiff(copied, remapped).stale).toBe(false);

        editSchedule(base, writer, [['scStrips', strips[0], 'estimateMinutes', 10]]);
        expect(daySource(projectSchedule(base, sources).days[0]).sourceHash).not.toBe(sourceHash);
        const reorderedStrips = { ...before, strips: [...before.strips].reverse() };
        expect(daySource(reorderedStrips).sourceHash).not.toBe(sourceHash);
      } finally { base.destroy(); restored.destroy(); copy.destroy(); }
    }), options);
});

test('undo removes local operations while remote survivors remain', () => {
  fc.assert(fc.property(time, fc.string({ maxLength: 100 }), (call, job) => {
    const { doc, writer, id, current } = fixture(), peer = new Y.Doc(), origin = Symbol();
    const manager = new Y.UndoManager(callSheetMaps.map(map => doc.getMap(map)), { trackedOrigins: new Set([origin]) });
    try {
      const row = addSheetRow(doc, writer, id, 'csRecipients', { call });
      Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
      editCallSheet(doc, writer, [['csRecipients', row, 'call', null], ['csRecipients', row, 'exists', false]], origin);
      editCallSheet(peer, replica(), [['csRecipients', row, 'job', job]]);
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer));
      manager.undo();
      expect(current().recipients[0]).toMatchObject({ call, job, id: row });
      manager.redo();
      expect(current().recipients).toHaveLength(0);
    } finally { manager.destroy(); peer.destroy(); doc.destroy(); }
  }), options);
});

test('project archive preserves operations, tombstones and texts, and rejects present bad blocks atomically', () => {
  fc.assert(fc.property(fc.string({ maxLength: 100 }), time, (body, call) => {
    const { doc, writer, id, current } = fixture(), copy = new Y.Doc();
    try {
      const a = addSheetRow(doc, writer, id, 'csRecipients', { call });
      const b = addSheetRow(doc, writer, id, 'csRecipients', { contactId: 'one-contact' });
      editCallSheet(doc, writer, [['csRecipients', b, 'exists', false]]);
      doc.getText(sheetText(a, 'instructions')).insert(0, body);
      const block = JSON.parse(JSON.stringify(collectCallSheets(doc)));
      restoreCallSheetArchive(copy, block);
      expect(projectCallSheets(copy)).toEqual(projectCallSheets(doc));
      expect(() => restoreCallSheetArchive(copy, { ...block, texts: [['wrong', body]] })).toThrow();
      expect(projectCallSheets(copy).sheets[0]).toEqual(current());
      duplicateCallSheets(doc, copy, new Map(), day => 'copy-' + day);
      const result = projectCallSheets(copy).sheets[0];
      expect(result.id).not.toBe(id);
      expect(result.recipients).toHaveLength(1);
      expect(result.recipients[0]).toMatchObject({ call, instructions: body });
      expect(result.recipients[0].id).not.toBe(a);
      restoreCallSheetArchive(copy, { version: 1, rows: [], texts: [] });
      expect(projectCallSheets(copy).sheets).toEqual([]);
    } finally { copy.destroy(); doc.destroy(); }
  }), options);
});

test('public projections and presentation lines exclude all private fields across grant combinations', () => {
  fc.assert(fc.property(fc.array(time, { minLength: 2, maxLength: 6 }), fc.nat(), (calls, seed) => {
    const { doc, writer, id, current } = fixture();
    try {
      doc.getText(sheetText(id, 'privateNotes')).insert(0, 'SECRET-PRIVATE-NOTES');
      const ids = calls.map((call, i) => {
        const row = addSheetRow(doc, writer, id, 'csRecipients', {
          displayName: 'Recipient-' + i, contactId: 'SECRET-CONTACT-' + i, phone: 'SECRET-PHONE-' + i, email: 'SECRET-EMAIL-' + i,
          call: (seed + i) % 2 ? call : null,
        });
        doc.getText(sheetText(row, 'instructions')).insert(0, 'Instructions-' + i + '-only');
        return row;
      });
      const contact = addSheetRow(doc, writer, id, 'csPublicContacts', { label: 'Office', phone: 'OPEN', approved: true });
      editCallSheet(doc, writer, [['csPublicContacts', contact, 'approval', { label: 'Office', phone: 'OPEN', email: '' }]]);
      const sheet = current();
      for (let selected = -1; selected < calls.length; selected++) {
        const view = publicCallSheet(sheet, 1, ids[selected] ?? null)!;
        const output = JSON.stringify(view) + callSheetLines(view).join('\n');
        expect(output).not.toContain('SECRET');
        expect(output).toContain('OPEN');
        for (const [index, rowId] of ids.entries()) {
          expect(output.includes('Recipient-' + index)).toBe(index === selected);
          expect(output.includes('Instructions-' + index + '-only')).toBe(index === selected);
          expect(output).not.toContain(rowId);
        }
      }
      editCallSheet(doc, writer, [['csPublicContacts', contact, 'phone', 'SECRET-CHANGED']]);
      expect(publicCallSheet(current(), 1, null)?.contacts).toEqual([]);
    } finally { doc.destroy(); }
  }), options);
});

test('arbitrary live values and weather inputs fail closed and CSV escapes every formula-capable personal column', () => {
  fc.assert(fc.property(fc.jsonValue(), fc.constantFrom('=', '@', '+', '-', '\t'), fc.stringMatching(/^[A-Za-z0-9]{0,24}$/), (raw, prefix, suffix) => {
    const { doc, writer, id, current } = fixture();
    try {
      doc.getMap('csSheets').set(tupleKey(['__proto__', 'source', crypto.randomUUID()]), { v: raw, t: 1, writer: 'replica' });
      expect(projectCallSheets(doc).invalid).toBe(1);
      expect(isWeather(raw)).toBe(false);
      const value = prefix + suffix;
      addSheetRow(doc, writer, id, 'csRecipients', { displayName: value, department: value, job: value, phone: value, email: value });
      const csv = callSheetCsv(current(), 'recipients', true);
      expect(csv).toContain("'" + value);
      expect(publicCallSheet(current(), 1, '__proto__')).toBeNull();
    } finally { doc.destroy(); }
  }), options);
});

test('DST gaps and folds remain explicit across the local timezone and day offset', () => {
  fc.assert(fc.property(fc.integer({ min: 0, max: 59 }), fc.constantFrom(-1, 0, 1), (minute, offset) => {
    const { doc, current } = fixture();
    try {
      const source = current().source;
      const dates = ['2026-10-31', '2026-11-01', '2026-11-02'];
      const date = dates[1 - offset];
      expect(timeError({ ...source, date }, { minute: 60 + minute, dayOffset: offset, fold: null })).toMatch(/occurrence/);
      expect(timeError({ ...source, date }, { minute: 60 + minute, dayOffset: offset, fold: 'earlier' })).toBeUndefined();
      const earlier = { minute: 60 + minute, dayOffset: offset, fold: 'earlier' as const };
      expect(formatSheetTime(earlier, { ...source, date })).toContain('earlier occurrence');
      expect(formatSheetTime(earlier, { ...source, date: '2026-11-12' })).not.toContain('occurrence');
      const gap = ['2026-03-07', '2026-03-08', '2026-03-09'][1 - offset];
      expect(timeError({ ...source, date: gap }, { minute: 120 + minute, dayOffset: offset, fold: 'later' })).toMatch(/gap/);
    } finally { doc.destroy(); }
  }), options);
});

test('the Call Sheets archive fence filters only Call Sheets operations and shared texts', () => {
  fc.assert(fc.property(fc.string({ minLength: 1, maxLength: 100 }), fc.string({ minLength: 1, maxLength: 100 }), (draft, label) => {
    const { doc, writer, id, dayId, current } = fixture(), peer = new Y.Doc();
    try {
      const base = Y.encodeStateAsUpdate(doc), vector = Y.encodeStateVector(doc);
      Y.applyUpdate(peer, base);
      const offline = replica();
      editCallSheet(peer, offline, [['csSheets', id, 'title', draft]]);
      const key = [...peer.getMap('csSheets').keys()].find(key => !doc.getMap('csSheets').has(key))!;
      const root = sheetText(id, 'privateNotes');
      peer.getText(root).insert(0, draft);
      editSchedule(peer, offline, [['scDays', dayId, 'label', label]]);
      const dayKey = [...peer.getMap('scDays').keys()].find(key => !doc.getMap('scDays').has(key))!;
      const dirty = { maps: { csSheets: [key], scDays: [dayKey] }, texts: [root] };
      editCallSheet(doc, writer, [['csSheets', id, 'title', 'Restored']]);
      const result = extractOfflineReplay(peer, dirty, [callSheetRestoreScope], vector);
      expect(result.dropped).toBe(true);
      applyOfflineReplay(doc, result.replay);
      expect(current()).toMatchObject({ title: 'Restored', privateNotes: '' });
      expect(projectSchedule(doc).days[0].label).toBe(label);
    } finally { doc.destroy(); peer.destroy(); }
  }), options);
});

test('cast suggestions use linked actor records and keep unresolved rows local', () => {
  fc.assert(fc.property(fc.string({ maxLength: 120 }), fc.constantFrom('constructor', '__proto__', 'role|id', 'script%id'), (actor, characterId) => {
    const { doc, writer, day, current } = fixture();
    try {
      doc.getMap('characters').set(characterId, { id: characterId, name: 'Mia', actor });
      doc.getMap('characters').set('decoy', { id: 'decoy', name: 'Mia', actor: 'Wrong person' });
      const projection = day();
      const withCast = { ...projection, totals: { ...projection.totals, cast: [
        { key: 'linked', name: 'Mia', characterId, stripIds: [] },
        { key: 'unresolved', name: 'Mia', characterId: null, stripIds: [] },
      ] } };
      refreshCallSheet(doc, writer, current(), withCast, { source: true, call: false, newCast: false });
      expect(current().recipients).toEqual([]);
      expect(dayDiff(current(), withCast).stale).toBe(false);
      refreshCallSheet(doc, writer, current(), withCast, { source: false, call: false, newCast: true });
      const sheet = current();
      const createdId = createCallSheet(doc, writer, withCast);
      const created = projectCallSheets(doc).sheets.find(row => row.id === createdId)!;
      for (const result of [sheet, created]) {
        expect(result.recipients.map(row => [row.displayName, row.characterIds, row.contactId])).toEqual([
          [actor, [characterId], null], ['', [], null],
        ]);
        expect(new Set(result.recipients.map(row => row.id)).size).toBe(2);
      }
      refreshCallSheet(doc, writer, sheet, withCast, { source: false, call: false, newCast: true });
      expect(projectCallSheets(doc).sheets.find(row => row.id === sheet.id)?.recipients).toEqual(sheet.recipients);
    } finally { doc.destroy(); }
  }), options);
});

test('public card approval expires when the phone returns under a new operation', () => {
  const { doc, writer, id, current } = fixture();
  try {
    const row = addSheetRow(doc, writer, id, 'csPublicContacts', { label: 'Office', phone: '123' });
    const approve = () => editCallSheet(doc, writer, [
      ['csPublicContacts', row, 'approved', true],
      ['csPublicContacts', row, 'approval', { label: 'Office', phone: '123', email: '',
        basis: publicContactBasis(projectCallSheets(doc).registers.get('csPublicContacts')!, row) }],
    ]);
    approve();
    expect(publicCallSheet(current(), 1, null)?.contacts).toHaveLength(1);
    editCallSheet(doc, writer, [['csPublicContacts', row, 'phone', '456']]);
    editCallSheet(doc, writer, [['csPublicContacts', row, 'phone', '123']]);
    expect(publicCallSheet(current(), 1, null)?.contacts).toEqual([]);
    approve();
    expect(publicCallSheet(current(), 1, null)?.contacts).toHaveLength(1);
  } finally { doc.destroy(); }
});
