import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { collectCarried, extractCarried, productionLimits, resolveLocalTime, restoreCarried, tupleKey } from '@inkwell/shared/kernel';
import { importFile, parseFdx, parseFountain, writeFdx, writeJson } from '@inkwell/shared/modules/transfer';
import {
  addScheduleScene, collectSchedule, createSchedule, createShootDay, duplicateSchedule, editSchedule,
  projectSchedule, publicSchedule, restoreSchedule, restoreScheduleArchive, scheduleCsv, scheduleDayFacts,
  scheduleNoteRoot, schedulePdf,
} from '@inkwell/shared/modules/shooting-schedule';

const originalScript = parseFountain('INT. STAGE - DAY\n\nMIA\nReady.\n\nEXT. ROAD - NIGHT\n\nWait.');
const editedScript = { ...originalScript, blocks: originalScript.blocks.slice(0, 3) };
const writer = () => ({ writer: crypto.randomUUID(), clock: 0 });
const read = (project: Y.Doc, script = originalScript, ids = ['A']) =>
  projectSchedule(project, new Map(ids.map(id => [id, { name: 'Coverage', script }]))).boards[0];

test('SC10 SC16: deletion, a merged fold and over-limit notes survive private round trips', async () => {
  const docs: Y.Doc[] = [];
  const doc = (base?: Y.Doc) => {
    const copy = new Y.Doc();
    docs.push(copy);
    if (base) Y.applyUpdate(copy, Y.encodeStateAsUpdate(base));
    return copy;
  };
  try {
    const project = doc();
    const replica = writer();
    const id = createSchedule(project, replica, 'Night shoot', ['A']);
    project.getMap('locations').set('Stage', { id: 'site', name: 'Stage' });
    const day = createShootDay(project, replica, id, 'Stage call', 'America/Toronto', undefined, { date: '2026-11-02' });
    const board = read(project);
    const strip = addScheduleScene(project, replica, board, board.available[1], day, null);
    const note = 'Private call notes. '.repeat(999) + 'x'.repeat(19);
    expect(note).toHaveLength(productionLimits.localNote - 1);
    const root = scheduleNoteRoot(day);
    project.getText(root).insert(0, note);

    const vector = Y.encodeStateVector(project);
    const planning = doc(project);
    const calendar = doc(project);
    editSchedule(planning, writer(), [
      ['scDays', day, 'primaryLocationId', 'site'],
      ['scDays', day, 'generalCall', { minute: 90, dayOffset: 0, fold: null }],
    ]);
    planning.getText(root).insert(note.length, 'A');
    planning.getText(scheduleNoteRoot(strip)).insert(0, 'Private road recovery note');
    editSchedule(calendar, writer(), [['scDays', day, 'date', '2026-11-01']]);
    calendar.getText(root).insert(note.length, 'B');
    calendar.getMap('locations').delete('Stage');
    expect(read(planning).days[0].callError).toBeUndefined();
    expect(read(calendar).days[0].callError).toBeUndefined();
    for (const peer of [calendar, planning]) Y.applyUpdate(project, Y.encodeStateAsUpdate(peer, vector));

    const merged = read(project, editedScript);
    const mergedDay = merged.days[0];
    expect(mergedDay.notes.slice(-2).split('').sort()).toEqual(['A', 'B']);
    expect(mergedDay.notes).toHaveLength(productionLimits.localNote + 1);
    const warnings = [
      'Choose the earlier or later occurrence of this local time.',
      'Location removed — choose another',
      'Schedule text is over the limit.',
    ];
    expect(scheduleDayFacts(mergedDay).warnings).toEqual(warnings);
    const check = (result: typeof merged, expectedWarnings = warnings) => {
      expect(scheduleDayFacts(result.days[0]).warnings).toEqual(expectedWarnings);
      expect(result.days[0].notes).toBe(mergedDay.notes);
      expect(result.strips).toEqual([expect.objectContaining({ status: 'orphan', notes: 'Private road recovery note' })]);
      expect(result.days[0].totals.scenes).toBe(0);
    };
    check(merged);
    const archive = doc();
    restoreScheduleArchive(archive, JSON.parse(JSON.stringify(collectSchedule(project))));
    check(read(archive, editedScript));
    const duplicate = doc();
    duplicateSchedule(project, duplicate, new Map([['A', 'Copy']]));
    check(read(duplicate, editedScript, ['Copy']));

    const carried = collectCarried({ project, docId: 'A', script: editedScript });
    for (const imported of [
      importFile('shoot.json', new TextEncoder().encode(writeJson(carried))),
      parseFdx(writeFdx(carried)),
    ]) {
      const destination = doc();
      restoreCarried({ project: destination, docId: 'Copy', script: imported }, extractCarried(imported));
      // Script transfer omits project locations.
      check(read(destination, imported, ['Copy']), [warnings[0], warnings[2]]);
    }

    const csv = scheduleCsv(merged);
    const summary = scheduleCsv(merged, true, true);
    const share = publicSchedule(merged);
    const bytes = await schedulePdf(merged, file => readFileSync(new URL('../fonts/' + file, import.meta.url)),
      { notes: true, inactive: true });
    const pdf = execFileSync('pdftotext', ['-raw', '-', '-'], { input: bytes, encoding: 'utf8' }).replace(/\s+/g, ' ');
    for (const warning of warnings) {
      expect(csv).toContain(warning);
      expect(summary).toContain(warning);
      expect(pdf).toContain(warning);
    }
    expect(summary).toContain(mergedDay.notes);
    expect(pdf).toContain('Private road recovery note');
    expect(pdf).toContain(mergedDay.notes.slice(-21).trim());
    expect(share.days[0]).toMatchObject({ warnings, strips: [] });
    expect(JSON.stringify(share)).not.toContain('Private');
  } finally {
    for (const document of docs) document.destroy();
  }
});

test('SC18: shared restore then repeat merge and duplication retain the winning placement', () => {
  const project = new Y.Doc(), peer = new Y.Doc(), duplicate = new Y.Doc();
  try {
    const replica = writer();
    const id = createSchedule(project, replica, 'Shared board', ['A', 'B']);
    const days = ['Stage', 'Road'].map(label => createShootDay(project, replica, id, label, 'UTC'));
    const vector = Y.encodeStateVector(project);
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(project));
    for (const [index, document] of [project, peer].entries()) {
      const board = read(document, originalScript, ['A', 'B']);
      const strip = addScheduleScene(document, writer(), board, board.available.find(scene => scene.ref.docId === 'A')!, days[index], null);
      document.getText(scheduleNoteRoot(strip)).insert(0, 'Take ' + index);
    }
    Y.applyUpdate(project, Y.encodeStateAsUpdate(peer, vector));
    const board = () => read(project, originalScript, ['A', 'B']);
    const original = board();
    const other = addScheduleScene(project, replica, original, original.available.find(scene => scene.ref.docId === 'B')!, days[0], null);
    const scope = { project, docId: 'A', script: originalScript };
    const snapshot = collectSchedule(project, scope);
    const expected = board();
    const details = (value: typeof expected) => value.days.map(day =>
      [
        day.label,
        { ...day.totals, cast: day.totals.cast.map(member => [member.name, member.stripIds.length]) },
        day.strips.map(row => [row.status, row.notes, row.placement?.rank]),
      ]);
    for (const mode of ['replace', 'merge', 'merge'] as const) {
      restoreSchedule(scope, snapshot, mode);
      expect(board().id).toBe(id);
      expect(board().days.map(day => day.id)).toEqual(days);
      expect(board().strips.map(row => row.id)).toContain(other);
      expect(details(board())).toEqual(details(expected));
    }
    duplicateSchedule(project, duplicate, new Map([['A', 'Copy A'], ['B', 'Copy B']]));
    expect(details(read(duplicate, originalScript, ['Copy A', 'Copy B']))).toEqual(details(expected));
  } finally {
    for (const document of [project, peer, duplicate]) document.destroy();
  }
});

test('SC10: JSON and FDX keep the active strip when portable IDs sort in reverse', () => {
  const project = new Y.Doc(), peer = new Y.Doc();
  try {
    const replica = writer();
    const id = createSchedule(project, replica, 'Shoot', ['A']);
    const days = ['Stage', 'Road'].map(label => createShootDay(project, replica, id, label, 'UTC'));
    const vector = Y.encodeStateVector(project);
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(project));
    for (const [index, document] of [project, peer].entries()) {
      const board = read(document);
      addScheduleScene(document, writer(), board, board.available[0], days[index], null);
    }
    Y.applyUpdate(project, Y.encodeStateAsUpdate(peer, vector));
    const portable = collectSchedule(project, { docId: 'A', script: originalScript });
    const ids = [...new Set(portable.rows.map(([, key]) => (JSON.parse(key) as string[])[0]))];
    const reversed = [...ids].sort().reverse();
    const activeDay = read(project).days.find(day => day.totals.scenes === 1)!.label;
    const payload = collectCarried({ project, docId: 'A', script: originalScript });
    for (const [format, imported] of [
      ['JSON', importFile('shoot.json', new TextEncoder().encode(writeJson(payload)))],
      ['FDX', parseFdx(writeFdx(payload))],
    ] as const) {
      const destination = new Y.Doc();
      let index = 0;
      // Format parsing and document creation are complete before overriding entity allocation.
      const uuid = vi.spyOn(crypto, 'randomUUID').mockImplementation(() => {
        const ordinal = reversed.indexOf(ids[index++]) + 1;
        return `00000000-0000-4000-8000-${String(ordinal || index + ids.length).padStart(12, '0')}`;
      });
      try {
        restoreCarried({ project: destination, docId: 'B', script: imported }, extractCarried(imported));
        const board = read(destination, imported, ['B']);
        const importedIds = destination.getMap('importedScheduleIds');
        expect(importedIds.get(tupleKey(['B', 'A', id]))).toBe(board.id);
        expect.soft(board.days.find(day => day.totals.scenes === 1)?.label, format).toBe(activeDay);
      } finally {
        uuid.mockRestore();
        destination.destroy();
      }
    }
  } finally {
    project.destroy();
    peer.destroy();
  }
});

test('SC10: restoring a script snapshot leaves its unchanged single-script day location linked', () => {
  const project = new Y.Doc();
  try {
    project.getMap('locations').set('Stage', { id: 'soundstage', name: 'Stage' });
    const replica = writer();
    const id = createSchedule(project, replica, 'Shoot', ['A']);
    const day = createShootDay(project, replica, id, 'Day one', 'UTC', undefined, { primaryLocationId: 'soundstage' });
    const scope = { project, docId: 'A', script: originalScript };
    const snapshot = collectSchedule(project, scope);
    expect(read(project).days[0]).toMatchObject({ id: day, location: { id: 'soundstage', name: 'Stage' } });

    restoreSchedule(scope, snapshot, 'replace');

    expect(project.getMap('locations').has('Stage')).toBe(true);
    expect(read(project).days[0]).toMatchObject({ id: day, location: { id: 'soundstage', name: 'Stage' } });
  } finally {
    project.destroy();
  }
});

test('SC19: a saved fold preference is not displayed as an occurrence when a day moves to UTC', () => {
  const project = new Y.Doc();
  try {
    const replica = writer();
    const board = createSchedule(project, replica, 'Shoot', ['A']);
    const generalCall = { minute: 90, dayOffset: 0, fold: 'later' } as const;
    const date = '2026-11-01';
    const day = createShootDay(project, replica, board, 'Call', 'America/Toronto', undefined, { date, generalCall });
    expect(scheduleDayFacts(read(project).days[0]).call).toBe('General call · 01:30 · later occurrence');
    editSchedule(project, replica, [['scDays', day, 'timezone', 'UTC']]);

    const updated = read(project).days[0];
    expect(updated.callError).toBeUndefined();
    expect(resolveLocalTime(date, 'UTC', generalCall)).toEqual(
      resolveLocalTime(date, 'UTC', { ...generalCall, fold: 'earlier' }),
    );
    expect(scheduleDayFacts(updated).call).toBe('General call · 01:30');
  } finally {
    project.destroy();
  }
});
