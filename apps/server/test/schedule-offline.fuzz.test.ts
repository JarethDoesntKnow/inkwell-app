import fc from 'fast-check';
import { expect, test } from 'vitest';
import * as Y from 'yjs';
import { type RegisterWrite } from '@inkwell/shared/kernel';
import { createSchedule, createShootDay, editSchedule, projectSchedule } from '@inkwell/shared/modules/shooting-schedule';
import { scheduleGuard } from '../src/modules/shooting-schedule/guard.js';
import type { ServerServices } from '../src/core/modules/api.js';

const guard = scheduleGuard({ db: { prepare: () => ({ get: () => undefined }) } } as unknown as ServerServices);
const replica = () => ({ writer: crypto.randomUUID(), clock: 0 });

test('independently valid offline field writes sync in either order', () => {
  const zones = fc.constantFrom(
    { timezone: 'America/Toronto', date: '2026-11-01', minute: 60 },
    { timezone: 'America/Toronto', date: '2026-03-08', minute: 120 },
    { timezone: 'Europe/London', date: '2026-10-25', minute: 60 },
    { timezone: 'Australia/Sydney', date: '2026-10-04', minute: 120 },
  );
  fc.assert(fc.property(zones, fc.integer({ min: 0, max: 59 }), fc.string({ minLength: 1, maxLength: 24 }), fc.string({ maxLength: 24 }),
    ({ timezone, date, minute }, offset, label, unit) => {
      const original = new Y.Doc();
      const clones: Y.Doc[] = [];
      try {
        const writer = replica();
        const board = createSchedule(original, writer, 'Shoot', []);
        const day = createShootDay(original, writer, board, 'Stage', 'UTC', undefined, {
          date: '2026-01-10', generalCall: { minute: 720, dayOffset: 0, fold: null },
        });
        const baseline = Y.encodeStateAsUpdate(original), vector = Y.encodeStateVector(original);
        const fork = () => {
          const doc = new Y.Doc();
          clones.push(doc);
          Y.applyUpdate(doc, baseline);
          return doc;
        };
        const generalCall = { minute: minute + offset, dayOffset: 0, fold: null };
        const sets: RegisterWrite[][] = [
          [['scDays', day, 'date', date], ['scDays', day, 'timezone', timezone], ['scDays', day, 'label', label]],
          [['scDays', day, 'generalCall', generalCall], ['scDays', day, 'unit', unit]],
        ];
        const apply = (document: Y.Doc, update: Uint8Array) => {
          guard({ name: 'project:p', document, update, structs: Y.decodeUpdate(update).structs, userId: 'editor' });
          Y.applyUpdate(document, update);
        };
        const updates = sets.map(writes => {
          const peer = fork();
          editSchedule(peer, replica(), writes);
          expect(projectSchedule(peer).days[0].callError).toBeUndefined();
          const update = Y.encodeStateAsUpdate(peer, vector);
          apply(fork(), update);
          return update;
        });
        for (const order of [updates, [...updates].reverse()]) {
          const server = fork();
          for (const update of order) apply(server, update);
          expect(projectSchedule(server).days[0]).toMatchObject({
            date, timezone, generalCall, label, unit, callError: expect.any(String),
          });
        }
      } finally {
        for (const doc of [original, ...clones]) doc.destroy();
      }
    }), { numRuns: Number(process.env.FUZZ_RUNS) || 150, seed: Number(process.env.FUZZ_SEED) || 91731 });
});
