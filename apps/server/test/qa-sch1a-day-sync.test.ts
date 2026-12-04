import { expect, test } from 'vitest';
import * as Y from 'yjs';
import { createSchedule, createShootDay, editSchedule, projectSchedule } from '@inkwell/shared/modules/shooting-schedule';
import { scheduleGuard } from '../src/modules/shooting-schedule/guard.js';
import type { ServerServices } from '../src/core/modules/api.js';

const services = {
  db: { prepare: () => ({ get: () => undefined }) },
} as unknown as ServerServices;

const replica = () => ({ writer: crypto.randomUUID(), clock: 0 });
const copy = (baseline: Uint8Array) => {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, baseline);
  return doc;
};

test.each(['date first', 'call first'])('concurrent valid day edits preserve independent labels and units (%s)', order => {
  const original = new Y.Doc(), writer = replica();
  const schedule = createSchedule(original, writer, 'Shoot', []);
  const day = createShootDay(original, writer, schedule, 'Stage', 'America/Toronto', undefined, {
    date: '2026-11-02', generalCall: { minute: 180, dayOffset: 0, fold: null },
  });
  const baseline = Y.encodeStateAsUpdate(original), vector = Y.encodeStateVector(original);
  const datePeer = copy(baseline), callPeer = copy(baseline), server = copy(baseline);
  try {
    editSchedule(datePeer, replica(), [['scDays', day, 'date', '2026-11-01'], ['scDays', day, 'label', 'New stage']]);
    editSchedule(callPeer, replica(), [
      ['scDays', day, 'generalCall', { minute: 90, dayOffset: 0, fold: null }], ['scDays', day, 'unit', 'Second unit'],
    ]);
    expect(projectSchedule(datePeer).days[0].callError).toBeUndefined();
    expect(projectSchedule(callPeer).days[0].callError).toBeUndefined();
    const guard = scheduleGuard(services);
    const errors: string[] = [];
    for (const peer of order === 'date first' ? [datePeer, callPeer] : [callPeer, datePeer]) {
      const update = Y.encodeStateAsUpdate(peer, vector);
      try {
        guard({ name: 'project:project', userId: 'editor', document: server, structs: Y.decodeUpdate(update).structs, update });
        Y.applyUpdate(server, update);
      } catch (error) {
        errors.push((error as Error).message);
      }
    }
    expect(projectSchedule(server).days[0], errors.join('\n')).toMatchObject({ label: 'New stage', unit: 'Second unit' });
  } finally {
    for (const doc of [original, datePeer, callPeer, server]) doc.destroy();
  }
});
