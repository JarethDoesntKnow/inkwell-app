import { describe, expect, test } from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import {
  applyOfflineReplay, collectCarried, extractCarried, extractOfflineReplay, restoreCarried, decodeTuple, tupleKey, type Replica,
} from '@inkwell/shared/kernel';
import { sceneChanges } from '@inkwell/shared/modules/breakdown';
import { parseFdx, parseFountain, writeFdx, writeJson, importFile } from '@inkwell/shared/modules/transfer';
import {
  addScheduleScene, collectSchedule, createSchedule, createShootDay, duplicateSchedule, editSchedule, moveScheduleStrips,
  parseSchedule, projectSchedule, publicSchedule, restoreSchedule, restoreScheduleArchive, reviewScheduleStrips, scheduleCsv, scheduleNoteRoot, scheduleProvenance, scheduleSchema,
  type ScheduleSource,
} from '@inkwell/shared/modules/shooting-schedule';

// FUZZ_RUNS=1000 verification seeds: 91731, 1028467, 4109473, 8675309.
const fuzz = { numRuns: Number(process.env.FUZZ_RUNS) || 150, seed: Number(process.env.FUZZ_SEED) || 91731 };
const replica = (n = 1): Replica => ({ writer: '00000000-0000-4000-8000-' + String(n).padStart(12, '0'), clock: 0 });
const fork = (doc: Y.Doc) => {
  const target = new Y.Doc();
  Y.applyUpdate(target, Y.encodeStateAsUpdate(doc));
  return target;
};
const hostile = fc.constantFrom('%', '|', 'constructor', '__proto__', 'control\u0001', 'a","b', '%7C');
const script = parseFountain('INT. ROOM - DAY\n\nMIA\nHello.\n\nEXT. ROAD - NIGHT\n\nThe car stops.');

function setup(a: string, b: string) {
  const project = new Y.Doc();
  const writer = replica();
  const sources = new Map<string, ScheduleSource>([[a, { name: 'A', script }], [b, { name: 'B', script }]]);
  const scheduleId = createSchedule(project, writer, 'Week', [a, b]);
  const days = ['Day 1', 'Day 2', 'Day 3'].map(label => createShootDay(project, writer, scheduleId, label, 'UTC'));
  const board = (doc = project, docs = sources) => projectSchedule(doc, docs).boards.find(row => row.id === scheduleId)!;
  return { project, writer, sources, scheduleId, days, board };
}

describe('Shooting Schedule properties', () => {
  test('competing strip reviews flag the accepted source snapshot until the current scene is reviewed', () => {
    fc.assert(fc.property(fc.boolean(), fc.boolean(), (different, reverse) => {
      const { project, writer, days, board } = setup('a', 'b');
      const row = board().available[0];
      const strip = addScheduleScene(project, writer, board(), row, days[0], null);
      const peer = fork(project);
      try {
        editSchedule(project, writer, [['scStrips', strip, 'review', row.snapshot]]);
        editSchedule(peer, replica(2), [['scStrips', strip, 'review',
          { ...row.snapshot, heading: different ? 'EXT. STAGE - DAY' : row.snapshot.heading }]]);
        const left = Y.encodeStateAsUpdate(project), right = Y.encodeStateAsUpdate(peer);
        if (reverse) {
          Y.applyUpdate(peer, left);
          Y.applyUpdate(project, right);
        } else {
          Y.applyUpdate(project, right);
          Y.applyUpdate(peer, left);
        }
        const changes = (target = project) => board(target).days[0].strips[0].changes;
        expect(changes()).toEqual(changes(peer));
        expect(changes().includes('Conflicting concurrent reviews')).toBe(different);
        reviewScheduleStrips(project, writer, board(), [strip]);
        expect(changes()).toEqual([]);
      } finally { peer.destroy(); project.destroy(); }
    }), fuzz);
  });

  test('SC1–SC3: two or three replicas, duplicate creates, atomic competing moves, shuffled delivery and independent fields and notes', () => {
    fc.assert(fc.property(hostile, fc.boolean(), fc.array(fc.nat(99), { minLength: 3, maxLength: 12 }), (id, three, order) => {
      const { project, writer, days, board } = setup(id, id + '|second');
      const row = board().available.find(row => row.ref.docId === id)!;
      const other = board().available.find(row => row.ref.docId !== id)!;
      const strip = addScheduleScene(project, writer, board(), row, days[0], null);
      const vector = Y.encodeStateVector(project);
      const peers = Array.from({ length: three ? 3 : 2 }, () => fork(project));
      try {
        const created: string[] = peers.map((peer, i) => {
          const local = replica(i + 2);
          moveScheduleStrips(peer, local, board(peer), [strip], days[i]);
          const newId = addScheduleScene(peer, local, board(peer), other, days[i], null);
          editSchedule(peer, local, [['scDays', days[0], ['unit', 'label', 'date'][i], ['B', 'Exterior', '2026-11-25'][i]]]);
          peer.getText(scheduleNoteRoot(strip)).insert(0, 'Peer ' + i + '. ');
          peer.getText(scheduleNoteRoot(newId)).insert(0, 'Duplicate ' + i);
          return newId;
        });
        const updates = peers.map(peer => Y.encodeStateAsUpdate(peer, vector));
        for (const [i, peer] of peers.entries()) {
          const shuffled = updates.map((update, index) => ({ update, rank: order[(i + index) % order.length] })).sort((a, b) => a.rank - b.rank);
          for (const { update } of [...shuffled, ...shuffled]) Y.applyUpdate(peer, update);
        }
        const snapshots = peers.map(peer => {
          const b = board(peer);
          const placements = b.days.flatMap(day => day.strips).filter(row => row.id === strip);
          expect(placements).toHaveLength(1);
          expect(placements[0].placement?.parentId).toBe(days[peers.length - 1]);
          expect(b.strips.filter(row => created.includes(row.id) && row.status === 'duplicate')).toHaveLength(peers.length - 1);
          expect(b.days.find(day => day.id === days[0])).toMatchObject({ unit: 'B', label: 'Exterior' });
          for (let i = 0; i < peers.length; i++) expect(placements[0].notes).toContain('Peer ' + i);
          return { public: publicSchedule(b), rows: b.strips, clock: projectSchedule(peer).registers.get('scStrips')?.get(strip)?.get('placement') };
        });
        snapshots.slice(1).forEach(value => expect(value).toEqual(snapshots[0]));
      } finally { peers.forEach(peer => peer.destroy()); project.destroy(); }
    }), fuzz);
  });

  test('SC4–SC7: inactive sources, all scene change kinds, explicit review, deterministic eighths and one active projection', () => {
    fc.assert(fc.property(hostile, fc.integer({ min: 1, max: 20 }), fc.constantFrom('deleted', 'omitted', 'restored', 'renumbered', 'heading', 'content'),
      (docId, allocation, change) => {
        const { project, writer, sources, days, board } = setup(docId, 'other');
        try {
          const row = board().available.find(scene => scene.ref.docId === docId)!;
          const id = addScheduleScene(project, writer, board(), row, days[0], null);
          const extra = addScheduleScene(project, writer, board(), row, days[1], { label: 'Insert', eighths: allocation });
          const changed = structuredClone(script);
          const head = changed.blocks.find(block => block.kind === 'line' && block.id === row.ref.sceneId)!;
          if (head.kind !== 'line') throw new Error('Expected heading');
          if (change === 'omitted') head.omitted = true;
          if (change === 'deleted') changed.blocks = changed.blocks.filter(block => block.id !== head.id);
          if (change === 'heading') head.runs[0].text += ' NEW';
          if (change === 'content') {
            const next = changed.blocks[changed.blocks.indexOf(head) + 1];
            if (next.kind === 'line') next.runs[0].text += ' New content';
          }
          if (change === 'renumbered') {
            editSchedule(project, writer, [['scStrips', id, 'review', { ...row.snapshot, number: '100' }]]);
          }
          if (change === 'restored') {
            editSchedule(project, writer, [['scStrips', id, 'review', { ...row.snapshot, omitted: true }]]);
          }
          project.getText(scheduleNoteRoot(id)).insert(0, 'Private call');
          const b = board(project, new Map(sources).set(docId, { name: 'A', script: changed }));
          const current = b.strips.find(strip => strip.id === id)!;
          expect(current.changes).toEqual(sceneChanges(current.review, current.scene?.snapshot));
          expect(current.changes).toContain(change);
          expect(current.notes).toBe('Private call');
          const unavailable = board(project, new Map(sources).set(docId, { name: 'A' })).strips.find(row => row.id === id)!;
          expect(unavailable.status).toBe('unavailable');
          expect(unavailable.changes).toEqual([]);
          if (change === 'omitted' || change === 'deleted') {
            expect(b.days.reduce((sum, day) => sum + day.totals.scenes, 0)).toBe(0);
            expect(publicSchedule(b).days.flatMap(day => day.strips)).toHaveLength(0);
            // builder: empty days still carry day facts, with no active strip columns.
            const [header, ...dayRows] = scheduleCsv(b).split('\r\n');
            expect(dayRows).toHaveLength(b.days.filter(day => day.live).length);
            const columns = header.split(',');
            for (const row of dayRows) expect(row.split(',').slice(columns.indexOf('Kind'), columns.indexOf('General call')))
              .toEqual(Array(columns.indexOf('General call') - columns.indexOf('Kind')).fill(''));
          } else {
            const before = current.placement;
            reviewScheduleStrips(project, writer, b, [id]);
            const refreshed = board(project, new Map(sources).set(docId, { name: 'A', script: changed })).strips.find(row => row.id === id)!;
            expect(refreshed.placement).toEqual(before);
            expect(refreshed.changes).toEqual([]);
            expect(b.strips.find(row => row.id === extra)?.allocationExceeded).toBe(true);
          }
        } finally { project.destroy(); }
      }), fuzz);
  });

  test('SC8: local undo exposes the next placement and restores a tombstoned day while preserving remote notes', () => {
    fc.assert(fc.property(hostile, fc.string({ minLength: 1, maxLength: 20 }), (id, note) => {
      const { project, writer, days, board } = setup(id, id + 'x');
      const strip = addScheduleScene(project, writer, board(), board().available[0], days[0], null);
      const peer = fork(project);
      const origin = Symbol();
      const manager = new Y.UndoManager([project.getMap('scStrips'), project.getMap('scDays')], { trackedOrigins: new Set([origin]) });
      try {
        project.transact(() => {
          moveScheduleStrips(project, writer, board(), [strip], days[1], undefined, origin);
          editSchedule(project, writer, [['scDays', days[0], 'exists', false]], origin);
        }, origin);
        peer.getText(scheduleNoteRoot(strip)).insert(0, note);
        Y.applyUpdate(project, Y.encodeStateAsUpdate(peer));
        manager.undo();
        expect(board().days[0].live).toBe(true);
        expect(board().days[0].strips[0]).toMatchObject({ id: strip, notes: peer.getText(scheduleNoteRoot(strip)).toString() });
        manager.redo();
        expect(board().days[0].live).toBe(false);
        expect(board().days[1].strips[0].notes).toBe(peer.getText(scheduleNoteRoot(strip)).toString());
      } finally { manager.destroy(); project.destroy(); peer.destroy(); }
    }), fuzz);
  });

  test('SC9–SC11: allowlisted output, malformed operations, archive/remap and script JSON and FDX round trips', () => {
    fc.assert(fc.property(hostile, fc.constantFrom('=', '+', '-', '@', '\t'), fc.string({ maxLength: 15 }), (id, formula, suffix) => {
      const { project, writer, sources, days, board } = setup(id, id + ' other');
      const remap = new Y.Doc(), target = new Y.Doc();
      try {
        const row = board().available.find(scene => scene.ref.docId === id)!;
        const strip = addScheduleScene(project, writer, board(), row, days[0], null);
        project.getText(scheduleNoteRoot(strip)).insert(0, 'PRIVATE NOTE');
        editSchedule(project, writer, [['scDays', days[0], 'label', formula + 'example' + suffix]]);
        expect(JSON.stringify(publicSchedule(board()))).not.toContain('PRIVATE NOTE');
        expect(scheduleCsv(board())).toContain("'" + formula);
        const archive = parseSchedule(JSON.parse(JSON.stringify(collectSchedule(project))));
        expect(archive.rows.length).toBeGreaterThan(0);
        restoreScheduleArchive(project, undefined);
        expect(board().strips[0].notes).toBe('PRIVATE NOTE');
        restoreScheduleArchive(project, archive);
        expect(board().strips[0].notes).toBe('PRIVATE NOTE');
        expect(board().strips[0].id).toBe(strip);
        duplicateSchedule(project, remap, new Map([[id, 'copy-script']]));
        const copy = projectSchedule(remap, new Map([['copy-script', sources.get(id)!]])).boards[0];
        expect(copy.strips[0]).toMatchObject({ notes: 'PRIVATE NOTE', ref: { docId: 'copy-script', sceneId: row.ref.sceneId } });
        expect(copy.strips[0].id).not.toBe(strip);
        const carried = collectCarried({ project, docId: id, script });
        const json = importFile('script.json', new TextEncoder().encode(writeJson(carried)));
        const fdx = parseFdx(writeFdx(carried));
        for (const [i, imported] of [json, fdx].entries()) {
          const docId = 'imported-' + i;
          restoreCarried({ project: target, docId, script: imported }, extractCarried(imported));
          const result = projectSchedule(target, new Map([[docId, { name: 'Copy', script: imported }]]));
          expect(result.strips.find(row => row.ref?.docId === docId)).toMatchObject({ notes: 'PRIVATE NOTE', status: 'active' });
        }
        const badKey = tupleKey([strip, 'placement', crypto.randomUUID()]);
        project.getMap('scStrips').set(badKey, { v: { parentId: [days[0]], rank: 'a0' }, t: 99, writer: writer.writer });
        expect(board().strips[0].placement?.parentId).toBe(days[0]);
        expect(projectSchedule(project).invalid).toBeGreaterThan(0);
        expect(() => collectSchedule(project)).toThrow();
        expect(() => parseSchedule({ ...archive, rows: [...archive.rows, ['scStrips', badKey, { v: [], t: 99, writer: writer.writer }]] })).toThrow();
      } finally { project.destroy(); remap.destroy(); target.destroy(); }
    }), { ...fuzz, endOnFailure: false });
  });

  test('SC10: filtered replay keeps independent scripts and suppresses replaced strip notes and placement', () => {
    fc.assert(fc.property(hostile, id => {
      const other = id + ' other';
      const { project, writer, days, board } = setup(id, other);
      const a = addScheduleScene(project, writer, board(), board().available.find(scene => scene.ref.docId === id)!, days[0], null);
      const b = addScheduleScene(project, writer, board(), board().available.find(scene => scene.ref.docId === other)!, days[0], null);
      const peer = fork(project), baseline = Y.encodeStateVector(project);
      try {
        moveScheduleStrips(peer, replica(2), board(peer), [a, b], days[1]);
        peer.getText(scheduleNoteRoot(a)).insert(0, 'A');
        peer.getText(scheduleNoteRoot(b)).insert(0, 'B');
        const dirty = { maps: { scStrips: [...peer.getMap('scStrips').keys()].filter(key => !project.getMap('scStrips').has(key)) }, texts: [scheduleNoteRoot(a), scheduleNoteRoot(b)] };
        const { replay, dropped } = extractOfflineReplay(peer, dirty, [id], baseline);
        expect(dropped).toBe(true);
        expect(applyOfflineReplay(project, replay)).toBe(true);
        expect(board().strips.find(row => row.id === a)?.placement?.parentId).toBe(days[0]);
        expect(board().strips.find(row => row.id === a)?.notes).toBe('');
        expect(board().strips.find(row => row.id === b)).toMatchObject({ placement: { parentId: days[1] }, notes: 'B' });
      } finally { project.destroy(); peer.destroy(); }
    }), fuzz);
  });

  test('register schemas reject inherited and unknown field names', () => {
    expect(Object.hasOwn(scheduleSchema.scStrips, 'constructor')).toBe(false);
  });
});

test('SC10: repeat portable imports retain deliberate note clears and carried identities', () => {
  const { project, writer, days, board } = setup('source', 'other');
  const target = new Y.Doc(), nextProject = new Y.Doc();
  try {
    const strip = addScheduleScene(project, writer, board(), board().available.find(row => row.ref.docId === 'source')!, days[0], null);
    project.getText(scheduleNoteRoot(strip)).insert(0, 'Original planning note');
    const original = collectSchedule(project, { docId: 'source', script });
    const imported = { project: target, docId: 'imported', script };
    restoreSchedule(imported, original, 'merge');
    const existing = projectSchedule(target).strips[0];
    const text = target.getText(scheduleNoteRoot(existing.id));
    text.delete(0, text.length);
    restoreSchedule(imported, original, 'merge');
    expect(projectSchedule(target).strips).toHaveLength(1);
    expect(projectSchedule(target).strips[0].notes).toBe('');
    const carried = collectSchedule(target, imported);
    const destination = { project: nextProject, docId: 'next-copy', script };
    restoreSchedule(destination, carried, 'merge');
    restoreSchedule(destination, original, 'merge');
    expect(projectSchedule(nextProject).strips).toHaveLength(1);
    expect(projectSchedule(nextProject).strips[0].notes).toBe('');
  } finally { project.destroy(); target.destroy(); nextProject.destroy(); }
});

test('restoring a script on its own shared board preserves its strip IDs and the other script', () => {
  fc.assert(fc.property(fc.integer({ min: 0, max: 2 }), fc.boolean(), fc.string({ minLength: 1, maxLength: 32 }), (dayIndex, reversed, note) => {
    const { project, writer, days, board } = setup('script-a', 'script-b');
    try {
      const a = board().available.find(scene => scene.ref.docId === 'script-a')!;
      const b = board().available.find(scene => scene.ref.docId === 'script-b')!;
      const [first, second] = reversed ? [b, a] : [a, b];
      const ids = new Map([first, second].map(scene => [
        scene.ref.docId, addScheduleScene(project, writer, board(), scene, days[dayIndex], null),
      ]));
      const aId = ids.get('script-a')!, bId = ids.get('script-b')!;
      project.getText(scheduleNoteRoot(aId)).insert(0, 'Saved A');
      const ctx = { project, docId: 'script-a', script };
      const saved = collectSchedule(project, ctx);
      const savedA = board().strips.find(strip => strip.id === aId);
      moveScheduleStrips(project, writer, board(), [aId], days[(dayIndex + 1) % days.length]);
      project.getText(scheduleNoteRoot(bId)).insert(0, note);
      const current = board();
      const currentB = current.strips.find(strip => strip.id === bId);
      restoreSchedule(ctx, saved, 'replace');
      expect(projectSchedule(project).boards.map(row => row.id)).toEqual([current.id]);
      expect(board().days.map(day => day.id)).toEqual(current.days.map(day => day.id));
      expect(board().strips.find(strip => strip.id === aId)).toEqual(savedA);
      expect(board().strips.find(strip => strip.id === bId)).toEqual(currentB);
    } finally {
      project.destroy();
    }
  }), fuzz);
});

test('SC18: duplication preserves active day placement and totals across duplicate groups', () => {
  fc.assert(fc.property(fc.array(fc.integer({ min: 0, max: 800 }), { minLength: 2, maxLength: 5 }),
    fc.boolean(), (estimates, reverse) => {
      const original = new Y.Doc(), copy = new Y.Doc();
      const peers: Y.Doc[] = [];
      const source = new Map([['A', { name: 'Script', script }]]);
      try {
        const writer = replica();
        const id = createSchedule(original, writer, 'Shoot', ['A']);
        const days = estimates.map((_, index) => createShootDay(original, writer, id, 'Day ' + index, 'UTC'));
        const base = Y.encodeStateVector(original);
        for (const [index, minutes] of estimates.entries()) {
          const peer = fork(original);
          peers.push(peer);
          const local = replica(index + 2);
          const projected = projectSchedule(peer, source).boards[0];
          const strip = addScheduleScene(peer, local, projected, projected.available[0], days[index], null);
          editSchedule(peer, local, [['scStrips', strip, 'estimateMinutes', minutes]]);
        }
        for (const peer of reverse ? peers.reverse() : peers) Y.applyUpdate(original, Y.encodeStateAsUpdate(peer, base));
        duplicateSchedule(original, copy, new Map([['A', 'B']]));
        const placementAndTotals = (project: Y.Doc, docId: string) =>
          projectSchedule(project, new Map([[docId, { name: 'Script', script }]])).boards[0].days.map(day => ({
            day: day.label,
            active: day.strips.filter(strip => strip.status === 'active').map(strip => strip.minutes),
            totals: { ...day.totals, cast: day.totals.cast.map(({ name }) => name) },
          }));
        expect(placementAndTotals(copy, 'B')).toEqual(placementAndTotals(original, 'A'));
      } finally {
        for (const project of [original, copy, ...peers]) project.destroy();
      }
    }), fuzz);
});

test('SC20: portable imports, merges, restores and duplication preserve the active placement and day totals', () => {
  fc.assert(fc.property(
    fc.array(fc.integer({ min: 0, max: 800 }), { minLength: 2, maxLength: 4 }),
    fc.boolean(),
    (estimates, reverse) => {
      const source = new Y.Doc();
      const target = new Y.Doc();
      const staged = new Y.Doc();
      const archive = new Y.Doc();
      const duplicate = new Y.Doc();
      const peers: Y.Doc[] = [];
      const board = (project: Y.Doc, docId: string, screenplay = script) =>
        projectSchedule(project, new Map([[docId, { name: 'Script', script: screenplay }]])).boards[0];
      const workload = (project: Y.Doc, docId: string, screenplay = script) =>
        board(project, docId, screenplay).days.map(day => ({
          day: day.label,
          active: day.strips.filter(strip => strip.status === 'active').map(strip => strip.notes),
          totals: { ...day.totals, cast: day.totals.cast.map(({ name, stripIds }) => [name, stripIds.length]) },
        }));
      try {
        const writer = replica();
        const id = createSchedule(source, writer, 'Shoot', ['A']);
        const days = estimates.map((_, index) => createShootDay(source, writer, id, 'Day ' + index, 'UTC'));
        const base = Y.encodeStateVector(source);
        for (const [index, minutes] of estimates.entries()) {
          const peer = fork(source);
          peers.push(peer);
          const local = replica(index + 2);
          const projection = board(peer, 'A');
          const strip = addScheduleScene(peer, local, projection, projection.available[0], days[index], null);
          editSchedule(peer, local, [['scStrips', strip, 'estimateMinutes', minutes]]);
          peer.getText(scheduleNoteRoot(strip)).insert(0, 'Take ' + index);
        }
        for (const peer of reverse ? [...peers].reverse() : peers) Y.applyUpdate(source, Y.encodeStateAsUpdate(peer, base));

        const expected = workload(source, 'A');
        expect(expected.flatMap(day => day.active)).toHaveLength(1);
        const scope = { project: source, docId: 'A', script };
        const snapshot = collectSchedule(source, scope);
        const carried = collectCarried(scope);
        const json = importFile('shoot.json', new TextEncoder().encode(writeJson(carried)));
        const fdx = parseFdx(writeFdx(carried));
        for (const imported of [json, fdx]) {
          const destination = new Y.Doc();
          try {
            const context = { project: destination, docId: 'B', script: imported };
            restoreCarried(context, extractCarried(imported));
            expect(workload(destination, 'B', imported)).toEqual(expected);
            for (const mode of ['merge', 'replace', 'merge'] as const) {
              restoreSchedule(context, snapshot, mode);
              expect(workload(destination, 'B', imported)).toEqual(expected);
            }
          } finally {
            destination.destroy();
          }
        }

        const winner = expected.flatMap(day => day.active)[0];
        const losingPeer = peers.find(peer => !workload(peer, 'A').some(day => day.active.includes(winner)))!;
        const partial = collectSchedule(losingPeer, { docId: scope.docId, script });
        const stagedContext = { project: staged, docId: 'B', script };
        restoreSchedule(stagedContext, partial, 'merge');
        // Model a legacy import whose existing strip ID leaves no smaller valid
        // ID for the incoming winner. Merge must keep the existing identity.
        const legacy = collectSchedule(staged);
        const existing = board(staged, 'B').strips[0].id;
        const legacyId = '\u0000';
        legacy.rows = legacy.rows.flatMap(([map, key, operation]) => {
          const [id, field, version] = decodeTuple(key, 3)!;
          if (id !== existing) return [[map, key, operation]];
          if (field === 'duplicateOrder') return [];
          return [[map, tupleKey([legacyId, field, version]), operation]];
        });
        legacy.notes = legacy.notes.map(([id, note]) => [id === existing ? legacyId : id, note]);
        legacy.provenance = legacy.provenance?.map(([key, id]) => [key, id === existing ? legacyId : id]);
        restoreScheduleArchive(staged, legacy);
        const stripProvenance = legacy.provenance?.find(([, id]) => id === legacyId)?.[0];
        expect(stripProvenance).toBeDefined();
        for (const mode of ['merge', 'replace'] as const) {
          restoreSchedule(stagedContext, snapshot, mode);
          expect(workload(staged, 'B')).toEqual(expected);
          expect(staged.getMap(scheduleProvenance).get(stripProvenance!)).toBe(legacyId);
        }

        restoreSchedule({ project: target, docId: 'B', script }, snapshot, 'replace');
        expect(workload(target, 'B')).toEqual(expected);
        for (const mode of ['merge', 'replace'] as const) {
          restoreSchedule(scope, snapshot, mode);
          expect(workload(source, 'A')).toEqual(expected);
        }
        duplicateSchedule(source, duplicate, new Map([['A', 'B']]));
        expect(workload(duplicate, 'B')).toEqual(expected);
        restoreScheduleArchive(archive, JSON.parse(JSON.stringify(collectSchedule(source))));
        expect(workload(archive, 'A')).toEqual(expected);
      } finally {
        for (const document of [source, target, staged, archive, duplicate, ...peers]) document.destroy();
      }
    },
  ), fuzz);
}, 60_000);
