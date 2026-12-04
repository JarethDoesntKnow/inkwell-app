import { expect, test } from 'vitest';
import * as Y from 'yjs';
import { resolveLocalTime, isTimeZone, tupleKey } from '@inkwell/shared/kernel';
import { importFile, parseFdx, parseFountain, writeFdx, writeJson } from '@inkwell/shared/modules/transfer';
import { collectCarried, extractCarried, restoreCarried, type RegisterWrite } from '@inkwell/shared/kernel';
import {
  addScheduleScene, collectSchedule, createSchedule, createShootDay, currentDayOrder, duplicateSchedule,
  editSchedule, moveScheduleStrips, projectSchedule, restoreScheduleArchive, scheduleNoteRoot, scheduleProvenance,
  respaceShootDay, restoreSchedule,
} from '@inkwell/shared/modules/shooting-schedule';

const replica = () => ({ writer: crypto.randomUUID(), clock: 0 });
const script = parseFountain('INT. STAGE - DAY\n\nMIA\nHello.\n\nEXT. ROAD - NIGHT\n\nJAY\nGoodbye.');
const sources = new Map([['script', { name: 'Script', script }]]);

test('JSON and FDX round-trip orphan and undone-creation notes, review baselines and provenance', () => {
  const project = new Y.Doc();
  const writer = replica();
  const schedule = createSchedule(project, writer, 'Shoot', ['script']);
  const day = createShootDay(project, writer, schedule, 'Day', 'America/Toronto');
  const board = () => projectSchedule(project, sources).boards[0];
  const first = addScheduleScene(project, writer, board(), board().available[0], day, null);
  const second = addScheduleScene(project, writer, board(), board().available[1], day, null);
  editSchedule(project, writer, [['scStrips', first, 'sceneRef', { docId: 'script', sceneId: 'gone' }]]);
  const exists = [...project.getMap('scStrips').keys()].find(key => {
    const [id, field] = JSON.parse(key);
    return id === second && field === 'exists';
  })!;
  project.getMap('scStrips').delete(exists);
  project.getText(scheduleNoteRoot(first)).insert(0, 'Orphan note');
  project.getText(scheduleNoteRoot(second)).insert(0, 'Peer note after undo');
  project.getMap(scheduleProvenance).set(tupleKey(['script', 'origin', 'old-strip']), first);
  const carried = collectCarried({ project, docId: 'script', script });
  const json = importFile('schedule.json', new TextEncoder().encode(writeJson(carried)));
  const fdx = parseFdx(writeFdx(carried));
  for (const [format, imported] of [['JSON', json], ['FDX', fdx]] as const) {
    const target = new Y.Doc();
    restoreCarried({ project: target, docId: 'copy', script: imported }, extractCarried(imported));
    const rows = projectSchedule(target, new Map([['copy', { name: format, script: imported }]])).boards[0].strips;
    expect(rows).toHaveLength(2);
    for (const original of board().strips) {
      expect(rows.find(row => row.notes === original.notes)).toMatchObject({ review: original.review, status: original.status });
    }
    expect(target.getMap(scheduleProvenance).get(tupleKey(['copy', 'origin', 'old-strip']))).toBe(rows.find(row => row.notes === 'Orphan note')?.id);
    target.destroy();
  }
  const archive = JSON.parse(JSON.stringify(collectSchedule(project)));
  const archiveTarget = new Y.Doc(), duplicate = new Y.Doc();
  restoreScheduleArchive(archiveTarget, archive);
  expect(collectSchedule(archiveTarget)).toEqual(archive);
  duplicateSchedule(project, duplicate, new Map([['script', 'copy']]));
  const duplicateRows = projectSchedule(duplicate, new Map([['copy', { name: 'Copy', script }]])).boards[0].strips;
  expect(duplicateRows.map(row => row.notes)).toEqual(board().strips.map(row => row.notes));
  expect(duplicate.getMap(scheduleProvenance).get(tupleKey(['copy', 'origin', 'old-strip'])))
    .toBe(duplicateRows.find(row => row.notes === 'Orphan note')?.id);
  duplicate.destroy();
  archiveTarget.destroy();
  project.destroy();
});

test('empty and malformed project archive blocks distinguish clear, retain and atomic rejection', () => {
  const project = new Y.Doc(), empty = new Y.Doc();
  const writer = replica();
  createSchedule(project, writer, 'Later schedule', ['script']);
  const before = collectSchedule(project);
  restoreScheduleArchive(project, undefined);
  expect(collectSchedule(project)).toEqual(before);
  expect(() => restoreScheduleArchive(project, { ...before, version: 7 })).toThrow();
  expect(collectSchedule(project)).toEqual(before);
  restoreScheduleArchive(project, collectSchedule(empty));
  expect(projectSchedule(project).boards).toHaveLength(0);
  project.destroy();
  empty.destroy();
});

test.each(['JSON', 'FDX'])('%s explicit empty schedule clears newer data while a legacy file retains it', format => {
  const project = new Y.Doc(), empty = new Y.Doc();
  try {
    createSchedule(project, replica(), 'Newer schedule', ['script']);
    const before = collectSchedule(project);
    const roundTrip = (input: typeof script) => format === 'JSON'
      ? importFile('schedule.json', new TextEncoder().encode(writeJson(input)))
      : parseFdx(writeFdx(input));
    const legacy = roundTrip(script);
    restoreCarried({ project, docId: 'script', script: legacy }, extractCarried(legacy), 'replace');
    expect(collectSchedule(project)).toEqual(before);
    const snapshot = roundTrip(collectCarried({ project: empty, docId: 'script', script }));
    restoreCarried({ project, docId: 'script', script: snapshot }, extractCarried(snapshot), 'replace');
    expect(projectSchedule(project).boards).toHaveLength(0);
  } finally {
    project.destroy();
    empty.destroy();
  }
});

test('in-place replacement restores the saved note on a strip whose creation was undone', () => {
  const project = new Y.Doc();
  try {
    const writer = replica();
    const schedule = createSchedule(project, writer, 'Shoot', ['script']);
    const day = createShootDay(project, writer, schedule, 'Day', 'UTC');
    const board = () => projectSchedule(project, sources).boards[0];
    const id = addScheduleScene(project, writer, board(), board().available[0], day, null);
    const exists = [...project.getMap('scStrips').keys()].find(key => {
      const [entityId, field] = JSON.parse(key);
      return entityId === id && field === 'exists';
    })!;
    project.getMap('scStrips').delete(exists);
    const note = project.getText(scheduleNoteRoot(id));
    note.insert(0, 'Saved note');
    const snapshot = collectSchedule(project, { docId: 'script', script });
    note.delete(0, note.length);
    note.insert(0, 'Later note');
    restoreSchedule({ project, docId: 'script', script, inPlace: true }, snapshot, 'replace');
    expect(board().strips).toMatchObject([{ id, status: 'incomplete', notes: 'Saved note' }]);
  } finally { project.destroy(); }
});

test('Toronto gap and both folds resolve independently of host timezone and honor day offset', () => {
  const call = { minute: 90, dayOffset: 0, fold: null } as const;
  expect(resolveLocalTime('2026-11-01', 'America/Toronto', call).error).toMatch(/earlier or later/);
  expect(resolveLocalTime('2026-11-01', 'America/Toronto', { ...call, fold: 'earlier' }).instant)
    .toBe(Date.parse('2026-11-01T05:30:00Z'));
  expect(resolveLocalTime('2026-11-02', 'America/Toronto', { ...call, dayOffset: -1, fold: 'later' }).instant)
    .toBe(Date.parse('2026-11-01T06:30:00Z'));
  expect(resolveLocalTime('2026-03-08', 'America/Toronto', { ...call, minute: 150 }).error).toMatch(/gap/);
  expect(resolveLocalTime('2026-11-01', 'Australia/Lord_Howe', call).instant)
    .toBe(Date.parse('2026-10-31T14:30:00Z'));
});

test('IANA fixed-offset zone Etc/GMT+5 is accepted', () => {
  expect(isTimeZone('Etc/GMT+5')).toBe(true);
  expect(resolveLocalTime('2026-11-01', 'Etc/GMT+5', { minute: 90, dayOffset: 0, fold: null }).instant)
    .toBe(Date.parse('2026-11-01T06:30:00Z'));
});

test('a 600-strip schedule can recover an exhausted gap with explicit respacing', () => {
  const project = new Y.Doc();
  const writer = replica();
  const schedule = createSchedule(project, writer, 'Dense schedule', ['script']);
  const day = createShootDay(project, writer, schedule, 'Dense day', 'UTC');
  const prefix = 'a0' + '0'.repeat(253);
  const writes: RegisterWrite[] = Array.from({ length: 600 }, (_, i) => {
    const id = 'strip-' + i;
    const rank = i < 2 ? prefix + (i + 1) : 'a1' + (i + 1000) + 'z';
    return [
      ['scStrips', id, 'exists', true], ['scStrips', id, 'scheduleId', schedule],
      ['scStrips', id, 'kind', 'banner'], ['scStrips', id, 'bannerKind', 'meal'],
      ['scStrips', id, 'placement', { parentId: day, rank }],
    ] satisfies RegisterWrite[];
  }).flat();
  editSchedule(project, writer, writes);
  const board = () => projectSchedule(project, sources).boards[0];
  const before = currentDayOrder(project, schedule, day);
  expect(before).toHaveLength(600);
  expect(() => moveScheduleStrips(project, writer, board(), ['strip-2'], day, 'strip-1')).toThrow(/no room/i);
  expect(currentDayOrder(project, schedule, day)).toEqual(before);
  respaceShootDay(project, writer, schedule, day, before);
  expect(currentDayOrder(project, schedule, day).map(row => row.id)).toEqual(before.map(row => row.id));
  moveScheduleStrips(project, writer, board(), ['strip-2'], day, 'strip-1');
  const after = currentDayOrder(project, schedule, day);
  expect(after.slice(0, 3).map(row => row.id)).toEqual(['strip-0', 'strip-2', 'strip-1']);
  expect(new Set(after.map(row => row.rank)).size).toBe(600);
  expect(() => respaceShootDay(project, writer, schedule, day, before)).toThrow(/order changed/);
  expect(currentDayOrder(project, schedule, day)).toEqual(after);
  editSchedule(project, writer, [['scStrips', 'strip-2', 'placement', { parentId: day, rank: after[0].rank }]]);
  moveScheduleStrips(project, writer, board(), ['strip-3'], day, 'strip-2');
  expect(currentDayOrder(project, schedule, day).slice(0, 4).map(row => row.id))
    .toEqual(['strip-0', 'strip-3', 'strip-2', 'strip-1']);
  project.destroy();
});
