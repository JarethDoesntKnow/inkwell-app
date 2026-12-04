import * as Y from 'yjs';
import { decodeTuple } from '@inkwell/shared/kernel';
import { field, projectSchedule, readScheduleRegisters, scheduleMaps } from '@inkwell/shared/modules/shooting-schedule';
import { peek } from '../../kernel/sync/index.js';
import type { ViewContext } from '../../core/modules/api.js';
import type { SchedulePayload } from './types.js';
import { mayEditSchedule } from './data.js';

type CreationRecords = Map<object, Map<string, string>>;
const creationRecords = new WeakMap<Y.UndoManager, CreationRecords>();
const managers = new WeakMap<Y.Doc, Map<string, Y.UndoManager>>();
export function history(doc: Y.Doc, scheduleId: string) {
  let scoped = managers.get(doc);
  if (!scoped) {
    managers.set(doc, scoped = new Map());
    const current = scoped;
    doc.once('destroy', () => { for (const history of current.values()) history.destroy(); });
  }
  let manager = scoped.get(scheduleId);
  if (!manager) {
    const retained: CreationRecords = new Map();
    manager = new Y.UndoManager(scheduleMaps.map(name => doc.getMap(name)), {
      trackedOrigins: new Set(), captureTimeout: 0,
      deleteFilter(item) {
        if (!(item.parent instanceof Y.AbstractType) || item.parentSub === null) return true;
        const id = retained.get(item.parent)?.get(item.parentSub);
        return !id;
      },
    });
    creationRecords.set(manager, retained);
    scoped.set(scheduleId, manager);
  }
  return manager;
}
export function scheduleGesture(doc: Y.Doc, scheduleId: string, run: (origin: symbol) => void, texts: Y.Text[] = []) {
  const manager = history(doc, scheduleId), origin = Symbol('schedule gesture');
  if (texts.length) manager.addToScope(texts);
  manager.addTrackedOrigin(origin);
  manager.stopCapturing();
  const capture = (tr: Y.Transaction) => {
    if (tr.origin !== origin) return;
    for (const name of ['scDays', 'scStrips']) {
      const map = doc.getMap(name);
      const changed = [...tr.changed].find(([type]) => Object.is(type, map))?.[1];
      if (!changed) continue;
      const rows = [...changed].flatMap(key => {
        const tuple = key && decodeTuple(key, 3);
        return key && tuple ? [{ key, id: tuple[0], field: tuple[1] }] : [];
      });
      // Only creation writes ownership and existence together. Keep the
      // initial metadata so a peer can still deliver notes after an undo.
      const owners = new Set(rows.filter(row => row.field === 'scheduleId').map(row => row.id));
      const created = new Set(rows.filter(row => row.field === 'exists' && owners.has(row.id)).map(row => row.id));
      if (!created.size) continue;
      const retained = creationRecords.get(manager)!;
      let keys = retained.get(map);
      if (!keys) retained.set(map, keys = new Map());
      for (const row of rows) if (row.field !== 'exists' && created.has(row.id)) keys.set(row.key, row.id);
    }
  };
  doc.on('afterTransaction', capture);
  try { doc.transact(() => run(origin), origin); }
  finally { doc.off('afterTransaction', capture); manager.removeTrackedOrigin(origin); manager.stopCapturing(); }
}

export function target(ctx: ViewContext<SchedulePayload>) {
  const conn = ctx.projectId ? peek('project:' + ctx.projectId) ?? null : null;
  if (!ctx.canEdit || !conn || !mayEditSchedule(conn)) return null;
  const day = ctx.payload.dayId;
  const id = ctx.payload.scheduleId ?? (day ? field<string>(readScheduleRegisters(conn.ydoc).maps.get('scDays')!, day, 'scheduleId') :
    projectSchedule(conn.ydoc).boards[0]?.id);
  if (!id) return null;
  const manager = history(conn.ydoc, id);
  return {
    canUndo: () => manager.canUndo(), canRedo: () => manager.canRedo(),
    undo: () => { if (mayEditSchedule(conn)) manager.undo(); },
    redo: () => { if (mayEditSchedule(conn)) manager.redo(); },
  };
}
