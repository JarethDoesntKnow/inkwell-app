import { expect, test, vi } from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import { allLines } from '@inkwell/shared/kernel';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { buildScreenplayGraph } from '../src/modules/graph/screenplay.js';
import { build as buildScheduleGraph } from '../src/modules/shooting-schedule/graph.js';
import { applyTextDiff } from '@inkwell/shared/modules/breakdown';
import { addScheduleScene, createSchedule, createShootDay, editSchedule, projectSchedule, scheduleNoteRoot } from '@inkwell/shared/modules/shooting-schedule';
import { mapSelection } from '../src/kernel/editor/CollaborativeTextInput.js';
import { history, scheduleGesture } from '../src/modules/shooting-schedule/history.js';

// FUZZ_RUNS=1000 verification seeds: 91731, 1028467, 4109473, 8675309.
vi.mock('../src/lib/store.js', () => ({ useStore: { getState: () => ({}) } }));
const fuzz = { numRuns: Number(process.env.FUZZ_RUNS) || 150, seed: Number(process.env.FUZZ_SEED) || 91731 };
test('SC8: pane gestures undo atomically across new texts while focused field deltas preserve other sessions', () => {
  fc.assert(fc.property(fc.string({ minLength: 1, maxLength: 32 }), fc.string({ minLength: 1, maxLength: 32 }), (a, b) => {
    const project = new Y.Doc(), peer = new Y.Doc();
    try {
      const writer = { writer: crypto.randomUUID(), clock: 0 };
      const id = createSchedule(project, writer, 'Film', []);
      const day = createShootDay(project, writer, id, 'Day 1', 'UTC');
      Y.applyUpdate(peer, Y.encodeStateAsUpdate(project));
      const shared = project.getText(scheduleNoteRoot(day));
      scheduleGesture(project, id, origin => {
        editSchedule(project, writer, [['scDays', day, 'unit', 'A']], origin);
        applyTextDiff(shared, a);
      }, [shared]);
      peer.getText(scheduleNoteRoot(day)).insert(0, b);
      Y.applyUpdate(project, Y.encodeStateAsUpdate(peer));
      history(project, id).undo();
      expect(shared.toString()).toBe(b);
      expect(projectSchedule(project).days[0].unit).toBe('');
      history(project, id).redo();
      expect(shared.toString()).toContain(b);
      expect(shared.toString()).toContain(a);
      expect(projectSchedule(project).days[0].unit).toBe('A');
    } finally { project.destroy(); peer.destroy(); }
  }), fuzz);
});

test('SC12: a remote prefix insertion/deletion preserves selected text and caret bounds', () => {
  fc.assert(fc.property(fc.string({ minLength: 1, maxLength: 32 }), fc.string({ minLength: 1, maxLength: 32 }),
    fc.integer({ min: 0, max: 31 }), (base, added, start) => {
      const from = start % base.length, end = base.length;
      const first = mapSelection([{ insert: added }], from, end);
      expect((added + base).slice(...first)).toBe(base.slice(from, end));
      const back = mapSelection([{ delete: added.length }], first[0], first[1]);
      expect(back).toEqual([from, end]);
    }), fuzz);
});

test('SC8 SC10: undoing a day creation retains peer notes and enough metadata to restore it', () => {
  const project = new Y.Doc(), peer = new Y.Doc();
  try {
    const replica = { writer: crypto.randomUUID(), clock: 0 };
    const id = createSchedule(project, replica, 'Film', []);
    let day = '';
    scheduleGesture(project, id, origin => { day = createShootDay(project, replica, id, 'Location survey', 'UTC', origin); });
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(project));
    peer.getText(scheduleNoteRoot(day)).insert(0, 'Remote parking instructions');
    history(project, id).undo();
    Y.applyUpdate(project, Y.encodeStateAsUpdate(peer));
    expect(projectSchedule(project).boards[0].days[0]).toMatchObject({
      id: day, live: false, label: 'Location survey', notes: 'Remote parking instructions',
    });
    history(project, id).redo();
    expect(projectSchedule(project).boards[0].days[0]).toMatchObject({ id: day, live: true, notes: 'Remote parking instructions' });
  } finally { project.destroy(); peer.destroy(); }
});

test('SC6: the real relationship graph uses the same active day, scene, cast and location as the board', () => {
  const project = new Y.Doc();
  try {
    const writer = { writer: crypto.randomUUID(), clock: 0 };
    const script = parseFountain('INT. HOUSE - DAY\n\nMIA\nHello.\n\nEXT. ROAD - DAY\n\nThe car stops.');
    const documents = [{ id: 'doc', name: 'Story', kind: 'script' as const, script }];
    const sources = new Map([['doc', documents[0]]]);
    const character = { id: 'cast-mia', name: 'MIA' }, location = { id: 'location-house', name: 'HOUSE' };
    project.getMap('characters').set(character.id, character);
    project.getMap('locations').set(location.id, location);
    const id = createSchedule(project, writer, 'Film', ['doc']);
    const day = createShootDay(project, writer, id, 'First unit', 'UTC', undefined, { primaryLocationId: location.id });
    for (const scene of projectSchedule(project, sources).boards[0].available) {
      addScheduleScene(project, writer, projectSchedule(project, sources).boards[0], scene, day, null);
    }
    const [active, cut] = allLines(script).filter(line => line.type === 'scene');
    cut.revLine = 'rev:deleted';
    const base = buildScreenplayGraph(documents, [character], [location]);
    const graph = buildScheduleGraph({ project, documents, characters: [character], locations: [location], base });
    expect(graph.nodes.map(node => node.id)).toEqual(['schedule:' + id, 'shoot-day:' + day]);
    expect(graph.edges.map(edge => edge.target).sort()).toEqual([
      'character:MIA', 'document:doc', 'location:HOUSE', 'scene:doc:' + active.id, 'schedule:' + id,
    ].sort());
    expect(projectSchedule(project, sources).boards[0].days[0].totals.scenes).toBe(1);
  } finally { project.destroy(); }
});
