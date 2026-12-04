import fc from 'fast-check';
import { expect, test } from 'vitest';
import * as Y from 'yjs';
import { productionLimits, replaceScriptInYdoc } from '@inkwell/shared/kernel';
import {
  addScheduleScene, createSchedule, createShootDay, editSchedule, projectSchedule, scheduleDayFacts, scheduleNoteRoot,
} from '@inkwell/shared/modules/shooting-schedule';
import { anchorShot, isProductionText, projectShots, shotSources, textRoot } from '@inkwell/shared/modules/shot-list';
import { createFrame, projectStoryboard } from '@inkwell/shared/modules/storyboard';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import type { ServerServices } from '../src/core/modules/api.js';
import { createRegistry } from '@inkwell/shared/extensions';
import { validateDocument } from '../src/docValidators.js';
import type { DocumentValidator } from '../src/kernel/sync/validation.js';
import { isScheduleTextRoot, scheduleGuard } from '../src/modules/shooting-schedule/guard.js';
import { guard as shotGuard } from '../src/modules/shot-list/guard.js';
import { guard as storyboardGuard } from '../src/modules/storyboard/guard.js';

const script = parseFountain('INT. STAGE - DAY\n\nThe crew sets up.');
const empty = parseFountain('Title: Empty');
const source = shotSources(script);
const scriptId = 'script';
const sources = new Map([[scriptId, { name: 'Script', script }]]);
const writer = () => ({ writer: crypto.randomUUID(), clock: 0 });
const fuzz = { numRuns: Number(process.env.FUZZ_RUNS) || 150, seed: Number(process.env.FUZZ_SEED) || 91731 };

const validators = createRegistry<DocumentValidator>();
validators.add('production-test', {
  id: 'production-test', kind: 'project', maxTextLength: productionLimits.hardStoredNote,
  isTextRoot: name => isProductionText(name) || isScheduleTextRoot(name),
});

function fixture() {
  const docs: Y.Doc[] = [];
  const fork = (base?: Y.Doc) => {
    const project = new Y.Doc();
    docs.push(project);
    if (base) Y.applyUpdate(project, Y.encodeStateAsUpdate(base));
    return project;
  };
  const state = { script, deleted: false };
  const services = {
    db: { prepare: (sql: string) => ({ get: (id: string, project: string) =>
      id === scriptId && project === 'stage' && (!state.deleted || !/deleted\s*=/.test(sql)) ? { id } : undefined }) },
    readDoc: () => {
      const doc = new Y.Doc();
      replaceScriptInYdoc(doc, state.script);
      return doc;
    },
  } as unknown as ServerServices;
  const guards = [shotGuard(services), storyboardGuard(services), scheduleGuard(services)];
  const base = fork();
  const replica = writer();
  const schedule = createSchedule(base, replica, 'Stage', [scriptId]);
  const day = createShootDay(base, replica, schedule, 'Shoot day', 'UTC');
  const board = projectSchedule(base, sources).boards[0];
  const strip = addScheduleScene(base, replica, board, board.available[0], day, null);
  const line = [...source.printable.keys()][1];
  const shot = anchorShot(base, scriptId, source, [line], () => false, { title: 'Wide' });
  const frame = createFrame(base, scriptId, shot);
  const apply = (project: Y.Doc, peer: Y.Doc, vector: Uint8Array) => {
    const update = Y.encodeStateAsUpdate(peer, vector);
    const { structs } = Y.decodeUpdate(update);
    for (const guard of guards) guard({ name: 'project:stage', document: project, structs, update, userId: 'writer' });
    Y.applyUpdate(project, update);
    validateDocument(project, 'project', undefined, validators);
  };
  const remove = (project: Y.Doc, map: string, id: string, index: number) => {
    const fields = project.getMap(map);
    for (const key of fields.keys()) if (JSON.parse(key)[index] === id) fields.delete(key);
  };
  return { base, schedule, day, strip, line, shot, frame, state, fork, apply, remove, close: () => docs.forEach(doc => doc.destroy()) };
}

test('SC16: references survive concurrent target removal and preserve independent text', () => {
  fc.assert(fc.property(fc.string({ minLength: 1, maxLength: 24 }), fc.boolean(), (text, reverse) => {
    const f = fixture();
    try {
      const { base, schedule, day, strip, line, shot, state, fork, apply, remove } = f;
      base.getMap('locations').set('stage', { id: 'stage-location', name: 'Stage' });
      const vec = Y.encodeStateVector(base);
      const peer = fork(base), retired = fork(base), server = fork(base);
      editSchedule(peer, writer(), [
        ['scDays', day, 'primaryLocationId', 'stage-location'],
        ['scStrips', strip, 'sceneRef', projectSchedule(base, sources).strips[0].ref],
        ['scStrips', strip, 'placement', { parentId: day, rank: 'a0' }],
      ]);
      peer.getText(scheduleNoteRoot(day)).insert(0, text);
      peer.getText(scheduleNoteRoot(strip)).insert(0, text);
      const frame = createFrame(peer, scriptId, shot, { caption: text });
      const newShot = anchorShot(peer, scriptId, source, [line], () => false, { title: text });
      const removeTargets = () => {
        retired.getMap('locations').delete('stage');
        if (reverse) remove(retired, 'scDays', day, 0);
        remove(retired, 'scStrips', strip, 0);
        remove(retired, 'shotFields', shot, 1);
        state.script = empty;
        state.deleted = true;
      };
      if (reverse) apply(server, peer, vec);
      removeTargets();
      Y.applyUpdate(server, Y.encodeStateAsUpdate(retired, vec));
      if (!reverse) apply(server, peer, vec);
      const orphaned = projectSchedule(server, new Map([[scriptId, { name: 'Script', gone: true }]]));
      expect(orphaned.strips.find(row => row.id === strip)).toMatchObject({ notes: text, status: 'incomplete' });
      expect(orphaned.days.find(row => row.id === day)).toMatchObject({ notes: text, live: !reverse });
      expect(scheduleDayFacts(orphaned.days.find(row => row.id === day)!).warnings).toContain('Location removed — choose another');
      expect(projectStoryboard(server, scriptId, shotSources(empty)).recovery).toContainEqual(expect.objectContaining({ id: frame, caption: text }));
      expect(projectShots(server, scriptId, shotSources(empty)).recovery).toContainEqual(expect.objectContaining({ id: newShot }));

      // A script link or a new day may outlive the board itself.
      const later = fork(base);
      const lateDay = createShootDay(later, writer(), schedule, 'Offline day', 'UTC');
      const withoutBoard = fork(base);
      remove(withoutBoard, 'scSchedules', schedule, 0);
      apply(withoutBoard, later, vec);
      expect(projectSchedule(withoutBoard, sources).days).toContainEqual(expect.objectContaining({ id: lateDay, live: false }));
    } finally { f.close(); }
  }), fuzz);
});

test('SC16: plain-text roots preserve both contributions at the soft boundary', () => {
  const roots = (f: ReturnType<typeof fixture>) => [
    scheduleNoteRoot(f.day), scheduleNoteRoot(f.strip), textRoot('shotNotes', scriptId, f.shot),
    textRoot('shotImageAlt', scriptId, 'image'), textRoot('frameCaption', scriptId, f.frame), textRoot('frameAlt', scriptId, f.frame),
  ];
  fc.assert(fc.property(fc.integer({ min: 0, max: 5 }), fc.integer({ min: 1, max: 8 }), fc.boolean(), fc.boolean(),
    (index, n, reverse, atStorageBoundary) => {
      const f = fixture();
      try {
        const { base, fork, apply } = f;
        const root = roots(f)[index];
        const limit = atStorageBoundary ? productionLimits.storedNote :
          index === 3 || index === 5 ? productionLimits.localAlt : productionLimits.localNote;
        base.getText(root).insert(0, 'x'.repeat(limit - n));
        const vector = Y.encodeStateVector(base);
        const peers = ['a', 'b'].map(char => {
          const peer = fork(base);
          peer.getText(root).insert(limit - n, char.repeat(n));
          return peer;
        });
        const server = fork(base);
        for (const peer of reverse ? peers.reverse() : peers) apply(server, peer, vector);
        const text = server.getText(root);
        expect(text.length).toBe(limit + n);
        expect([...text.toString().slice(limit - n)].sort().join('')).toBe('a'.repeat(n) + 'b'.repeat(n));
        if (index < 2) {
          const day = projectSchedule(server, sources).days[0];
          expect(index === 0 ? day.notesOverLimit : day.strips[0].notesOverLimit).toBe(true);
          expect(scheduleDayFacts(day).warnings).toContain('Schedule text is over the limit.');
        } else if (index < 4) {
          expect(projectShots(server, scriptId, source).oversizedText).toBe(1);
        } else {
          expect(projectStoryboard(server, scriptId, source).oversizedText).toBe(1);
        }
      } finally { f.close(); }
    }), fuzz);
});
