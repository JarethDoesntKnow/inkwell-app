import { expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { collectCarried, extractCarried, restoreCarried } from '@inkwell/shared/kernel';
import { importFile, parseFdx, parseFountain, writeFdx, writeJson } from '@inkwell/shared/modules/transfer';
import {
  addScheduleBanner, addScheduleScene, collectSchedule, createSchedule, createShootDay, duplicateSchedule, editSchedule,
  parseSchedule, projectSchedule, publicSchedule, restoreSchedule, restoreScheduleArchive, scheduleCsv, scheduleNoteRoot,
} from '@inkwell/shared/modules/shooting-schedule';

const script = parseFountain('INT. STAGE - DAY\n\nMIA\nReady.');
const writer = () => ({ writer: crypto.randomUUID(), clock: 0 });
const sources = (...ids: string[]) => new Map(ids.map(id => [id, { name: id, script }]));
const board = (project: Y.Doc, ...ids: string[]) => projectSchedule(project, sources(...ids)).boards[0];
const fork = (doc: Y.Doc) => {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  return copy;
};

test('SC10: project duplication preserves the active member of a concurrent duplicate pair', () => {
  const project = new Y.Doc(), copy = new Y.Doc();
  const replica = writer();
  const schedule = createSchedule(project, replica, 'Shoot', ['A']);
  const days = ['Stage', 'Road'].map(label => createShootDay(project, replica, schedule, label, 'UTC'));
  const peer = fork(project);
  try {
    const vector = Y.encodeStateVector(project);
    for (const [index, doc] of [project, peer].entries()) {
      const shoot = board(doc, 'A');
      const local = writer();
      const strip = addScheduleScene(doc, local, shoot, shoot.available[0], days[index], null);
      editSchedule(doc, local, [['scStrips', strip, 'estimateMinutes', 15 + 30 * index]]);
    }
    Y.applyUpdate(project, Y.encodeStateAsUpdate(peer, vector));
    const original = board(project, 'A');
    expect(original.strips.map(strip => strip.status).sort()).toEqual(['active', 'duplicate']);
    const allocationOrder = [...new Set(collectSchedule(project).rows.map(([, key]) => (JSON.parse(key) as string[])[0]))];
    const winner = original.strips.find(strip => strip.status === 'active')!.id;
    const loser = original.strips.find(strip => strip.status === 'duplicate')!.id;
    let i = 0;
    // Force a legal remap that reverses the duplicate pair's ID order.
    const ids = new Map(allocationOrder.map(id => [id, id === winner ? 99 : id === loser ? 1 : 10 + i++]));
    let otherAllocation = 300;
    const uuid = vi.spyOn(crypto, 'randomUUID').mockImplementation(() => {
      const next = allocationOrder.shift();
      return `00000000-0000-4000-8000-${String((next && ids.get(next)) ?? otherAllocation++).padStart(12, '0')}`;
    });
    try { duplicateSchedule(project, copy, new Map([['A', 'Copy A']])); }
    finally { uuid.mockRestore(); }
    expect(board(copy, 'Copy A').days.map(day => day.totals.minutes)).toEqual(original.days.map(day => day.totals.minutes));
  } finally { project.destroy(); peer.destroy(); copy.destroy(); }
});

test('SC10 SC14: empty, repeated and alternating script restores preserve a three-script shared board', () => {
  const ids = ['A', 'B', 'C'];
  const project = new Y.Doc();
  try {
    const replica = writer();
    const scope = (docId: string) => ({ project, docId, script });
    const empty = collectSchedule(project, scope('A'));
    const schedule = createSchedule(project, replica, 'Shared board', ids);
    const day = createShootDay(project, replica, schedule, 'Stage', 'America/Toronto');
    const strips = ids.map(id => {
      const shoot = board(project, ...ids);
      const strip = addScheduleScene(project, replica, shoot, shoot.available.find(row => row.ref.docId === id)!, day, null);
      project.getText(scheduleNoteRoot(strip)).insert(0, id + ' saved note');
      return strip;
    });
    const saved = ids.map(id => collectSchedule(project, scope(id)));
    const original = board(project, ...ids);
    restoreSchedule(scope('A'), empty, 'replace');
    expect(board(project, ...ids).strips.map(strip => strip.id)).toEqual(strips.slice(1));
    for (const index of [0, 2, 1, 0, 2, 1]) {
      editSchedule(project, replica, [['scStrips', strips[(index + 1) % ids.length], 'estimateMinutes', index + 10]]);
      const before = board(project, ...ids);
      restoreSchedule(scope(ids[index]), saved[index], 'replace');
      const current = board(project, ...ids);
      expect(projectSchedule(project, sources(...ids)).boards.map(item => item.id)).toEqual([schedule]);
      expect(current.days.map(item => item.id)).toEqual([day]);
      expect(current.strips.map(strip => [strip.id, strip.placement, strip.notes])).toEqual(
        original.strips.map(strip => [strip.id, strip.placement, strip.notes]),
      );
      expect(current.strips.filter(strip => strip.ref?.docId !== ids[index]))
        .toEqual(before.strips.filter(strip => strip.ref?.docId !== ids[index]));
    }
  } finally { project.destroy(); }
});

function flaggedSchedule(project: Y.Doc) {
  const replica = writer();
  const schedule = createSchedule(project, replica, 'Night shoot', ['A']);
  const day = createShootDay(project, replica, schedule, 'Stage', 'America/Toronto', undefined, {
    date: '2026-11-01', generalCall: { minute: 90, dayOffset: 0, fold: null },
  });
  const scene = board(project, 'A').available[0];
  addScheduleScene(project, replica, board(project, 'A'), scene, day, null);
  addScheduleBanner(project, replica, board(project, 'A'), day, 'meal', 'Midnight meal');
  addScheduleScene(project, replica, board(project, 'A'), scene, day, { label: 'Inserts', eighths: 1 });
  project.getText(scheduleNoteRoot(day)).insert(0, 'Private call notes');
  return day;
}

test('SC10 SC13: archive, JSON and FDX preserve a flagged schedule and its portable history', () => {
  const project = new Y.Doc(), archive = new Y.Doc(), json = new Y.Doc(), fdx = new Y.Doc();
  try {
    const day = flaggedSchedule(project);
    editSchedule(project, writer(), [['scDays', day, 'unit', 'Second unit']]);
    editSchedule(project, writer(), [['scDays', day, 'unit', 'Night unit']]);
    const original = board(project, 'A');
    const strip = original.strips.find(item => item.kind === 'scene')!;
    project.getText(scheduleNoteRoot(strip.id)).insert(0, 'Private strip notes');
    const summarize = (shoot: ReturnType<typeof board>) => shoot.days.map(item => ({
      label: item.label, date: item.date, timezone: item.timezone, unit: item.unit,
      call: item.generalCall, error: item.callError, notes: item.notes,
      totals: { ...item.totals, cast: item.totals.cast.map(member => member.name) },
      strips: item.strips.map(row => ({
        label: row.label, segment: row.segmentLabel, status: row.status, conflict: row.allocationExceeded,
        review: row.review, changes: row.changes, notes: row.notes, banner: row.bannerKind, eighths: row.eighths,
        minutes: row.minutes,
      })),
    }));
    const expected = summarize(board(project, 'A'));
    expect(expected[0].error).toMatch(/earlier or later/);
    expect(expected[0].strips.map(strip => strip.conflict)).toEqual([true, false, true]);
    const recoveryId = crypto.randomUUID();
    project.getText(scheduleNoteRoot(recoveryId)).insert(0, 'Text-only recovery');
    const backup = collectSchedule(project);
    restoreScheduleArchive(archive, parseSchedule(JSON.parse(JSON.stringify(backup))));
    expect(summarize(board(archive, 'A'))).toEqual(expected);
    expect(projectSchedule(archive, sources('A')).strips.find(item => item.id === recoveryId))
      .toMatchObject({ status: 'incomplete', notes: 'Text-only recovery' });
    const carried = collectCarried({ project, docId: 'A', script });
    for (const [doc, imported] of [
      [fdx, parseFdx(writeFdx(carried))],
      [json, importFile('shoot.json', new TextEncoder().encode(writeJson(carried)))],
    ] as const) {
      const ctx = { project: doc, docId: 'B', script: imported };
      restoreCarried(ctx, extractCarried(imported));
      expect(summarize(projectSchedule(doc, new Map([['B', { name: 'B', script: imported }]])).boards[0]))
        .toEqual(expected);
      expect(collectSchedule(doc, ctx).rows.filter(([map, key]) => map === 'scDays' && JSON.parse(key)[1] === 'unit')
        .map(([, , op]) => op.v)).toEqual(expect.arrayContaining(['Second unit', 'Night unit']));
    }
  } finally { for (const doc of [project, archive, json, fdx]) doc.destroy(); }
});

test('SC6 SC13: CSV and public projection disclose allocation conflicts until they are resolved', () => {
  const project = new Y.Doc();
  const peers: Y.Doc[] = [];
  try {
    flaggedSchedule(project);
    const [ordinary, segment] = board(project, 'A').strips.filter(strip => strip.kind === 'scene');
    editSchedule(project, writer(), [
      ['scStrips', ordinary.id, 'pageEighthsOverride', 0],
      ['scStrips', segment.id, 'pageEighthsOverride', 0],
    ]);
    const vector = Y.encodeStateVector(project);
    for (const strip of [ordinary, segment]) {
      const peer = fork(project);
      peers.push(peer);
      editSchedule(peer, writer(), [['scStrips', strip.id, 'pageEighthsOverride', 1]]);
      expect(board(peer, 'A').strips.some(item => item.allocationExceeded)).toBe(false);
    }
    for (const peer of peers) Y.applyUpdate(project, Y.encodeStateAsUpdate(peer, vector));
    const before = board(project, 'A');
    expect(before.strips.filter(strip => strip.allocationExceeded)).toHaveLength(2);
    const csv = scheduleCsv(before);
    const share = publicSchedule(before);
    editSchedule(project, writer(), [['scStrips', segment.id, 'pageEighthsOverride', 0]]);
    const after = board(project, 'A');
    expect(after.strips.some(strip => strip.allocationExceeded)).toBe(false);
    expect(JSON.stringify(publicSchedule(after))).not.toMatch(/allocation/i);
    expect([
      { format: 'CSV', disclosed: /allocation/i.test(csv) },
      { format: 'public share', disclosed: /allocation/i.test(JSON.stringify(share)) },
    ]).toEqual([
      { format: 'CSV', disclosed: true },
      { format: 'public share', disclosed: true },
    ]);
  } finally { for (const doc of [project, ...peers]) doc.destroy(); }
});

test('SC10: merging a snapshot after an in-place restore reuses the same shared board and day', () => {
  const project = new Y.Doc();
  try {
    const replica = writer();
    const schedule = createSchedule(project, replica, 'Shared board', ['A', 'B']);
    const day = createShootDay(project, replica, schedule, 'Stage', 'UTC');
    const shoot = board(project, 'A', 'B');
    const strip = addScheduleScene(project, replica, shoot, shoot.available[0], day, null);
    const scope = { project, docId: 'A', script };
    const snapshot = collectSchedule(project, scope);
    restoreSchedule(scope, snapshot, 'replace');
    const restored = projectSchedule(project, sources('A', 'B'));
    expect(restored.boards.map(item => item.id)).toEqual([schedule]);
    expect(restored.days.map(item => item.id)).toEqual([day]);
    expect(restored.strips.map(item => item.id)).toEqual([strip]);
    restoreSchedule(scope, snapshot, 'merge');
    expect(projectSchedule(project, sources('A', 'B')).boards.map(item => item.id)).toEqual([schedule]);
  } finally { project.destroy(); }
});
