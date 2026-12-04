import { expect, test } from 'vitest';
import * as Y from 'yjs';
import { createSchedule, createShootDay, editSchedule, projectSchedule, scheduleNoteRoot } from '@inkwell/shared/modules/shooting-schedule';
import { scheduleGuard } from '../src/modules/shooting-schedule/guard.js';
import type { ServerServices } from '../src/core/modules/api.js';

test('SC3 SC13: deleting a location does not discard a peer’s offline day edits', () => {
  const server = new Y.Doc(), peer = new Y.Doc(), control = new Y.Doc();
  const guard = scheduleGuard({ db: { prepare: () => ({ get: () => undefined }) } } as unknown as ServerServices);
  const apply = (document: Y.Doc, update: Uint8Array) => {
    guard({ name: 'project:fixture', document, structs: Y.decodeUpdate(update).structs, update, userId: 'editor' });
    Y.applyUpdate(document, update);
  };
  try {
    server.getMap('locations').set('warehouse', { id: 'warehouse-id', name: 'Warehouse' });
    const writer = { writer: crypto.randomUUID(), clock: 0 };
    const board = createSchedule(server, writer, 'Shoot', []);
    const day = createShootDay(server, writer, board, 'Stage', 'UTC');
    const baseline = Y.encodeStateAsUpdate(server);
    const vector = Y.encodeStateVector(server);
    for (const doc of [peer, control]) Y.applyUpdate(doc, baseline);
    peer.transact(() => {
      editSchedule(peer, { writer: crypto.randomUUID(), clock: 0 }, [
        ['scDays', day, 'primaryLocationId', 'warehouse-id'],
        ['scDays', day, 'unit', 'Second unit'],
      ]);
      peer.getText(scheduleNoteRoot(day)).insert(0, 'Call the site manager');
    });
    const pending = Y.encodeStateAsUpdate(peer, vector);
    apply(control, pending);
    expect(projectSchedule(control).days[0]).toMatchObject({
      location: { id: 'warehouse-id' }, unit: 'Second unit', notes: 'Call the site manager',
    });
    const converged = { location: null, unit: 'Second unit', notes: 'Call the site manager' };
    control.getMap('locations').delete('warehouse');
    expect(projectSchedule(control).days[0]).toMatchObject(converged);

    server.getMap('locations').delete('warehouse');
    expect(() => apply(server, pending)).not.toThrow();
    expect(projectSchedule(server).days[0]).toMatchObject(converged);
  } finally { for (const doc of [server, peer, control]) doc.destroy(); }
});
