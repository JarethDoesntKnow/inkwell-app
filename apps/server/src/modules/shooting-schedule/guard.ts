import { validateTextContribution } from '../../kernel/sync/productionText.js';
import * as Y from 'yjs';
import { productionLimits, decodeTuple, readOperation, readProductionTextRoot } from '@inkwell/shared/kernel';
import {
  field, parseScheduleNote, readScheduleRegisters, scheduleMaps, scheduleProvenance, scheduleSchema,
  type Placement, type SceneRef, type ScheduleMap,
} from '@inkwell/shared/modules/shooting-schedule';
import type { DocumentValidator, ServerServices } from '../../core/modules/api.js';
import { encodeStructs, updateMayTouchRoots } from '../../kernel/sync/validation.js';

const notePrefix = 'pptext:["schedule",';
const ownsRoot = (root: string) =>
  scheduleMaps.includes(root as ScheduleMap) ||
  root === scheduleProvenance ||
  root.startsWith(notePrefix) ||
  readProductionTextRoot(root)?.[0] === 'schedule';

export function scheduleGuard({ db }: ServerServices): NonNullable<DocumentValidator['beforeUpdate']> {
  return ({ name, document, structs, update, owners, userId }) => {
    if (!updateMayTouchRoots(document, structs, ownsRoot)) return;
    const projectId = name.slice('project:'.length);
    const scratch = new Y.Doc({ gc: document.gc });
    try {
      Y.applyUpdate(scratch, Y.encodeStateAsUpdate(document));
      if (document.store.pendingStructs?.update) Y.applyUpdateV2(scratch, document.store.pendingStructs.update);
      if (document.store.pendingDs) Y.applyUpdateV2(scratch, document.store.pendingDs);
      const roots = new Map<unknown, string>();
      for (const map of scheduleMaps) roots.set(scratch.getMap(map), map);
      const before = readScheduleRegisters(scratch);
      const changed = new Map<string, Set<string | null>>();
      scratch.on('afterTransaction', tr => {
        for (const [type, keys] of tr.changed) {
          let top = type as Y.AbstractType<unknown>;
          while (top._item?.parent instanceof Y.AbstractType) top = top._item.parent as Y.AbstractType<unknown>;
          const root = roots.get(top) ?? Y.findRootTypeKey(top);
          if (!root) continue;
          const tuple = readProductionTextRoot(root);
          if (!roots.has(top) && root !== scheduleProvenance && tuple?.[0] !== 'schedule' && !root.startsWith(notePrefix)) continue;
          let list = changed.get(root);
          if (!list) changed.set(root, list = new Set());
          for (const key of keys) list.add(key);
          if (top !== type) list.add(null);
        }
      });
      const previousClocks = Y.decodeStateVector(Y.encodeStateVector(scratch));
      Y.applyUpdate(scratch, update ?? encodeStructs(structs));
      if (scratch.store.pendingStructs || scratch.store.pendingDs) throw new Error('Incomplete collaborative update.');
      if (!changed.size) return;
      if (changed.has(scheduleProvenance)) throw new Error('Schedule import provenance is server-managed.');
      if (scheduleMaps.some(map => changed.get(map)?.has(null))) throw new Error('Schedule maps only accept field operations.');
      const after = readScheduleRegisters(scratch);
      if (after.blocked) throw new Error('Shooting Schedule storage limit reached.');
      const days = after.maps.get('scDays')!, strips = after.maps.get('scStrips')!;
      const crossSchedule = (parentId: string, scheduleId: unknown) => {
        const parentSchedule = field<string>(days, parentId, 'scheduleId');
        return !!parentSchedule && !!scheduleId && parentSchedule !== scheduleId;
      };
      const historicalIds = new Map<ScheduleMap, Set<string>>();
      const known = (map: ScheduleMap, id: string) => {
        if (after.maps.get(map)?.has(id) || before.maps.get(map)?.has(id)) return true;
        let history = historicalIds.get(map);
        if (!history) {
          history = new Set();
          for (const [key, item] of scratch.getMap(map)._map) {
            const parts = item.deleted && decodeTuple(key, 3);
            if (parts) history.add(parts[0]);
          }
          historicalIds.set(map, history);
        }
        return history.has(id);
      };
      const script = db.prepare("SELECT 1 FROM documents WHERE id = ? AND project_id = ? AND kind = 'script'");
      const checkScript = (id: string) => {
        if (!script.get(id, projectId)) throw new Error('Schedule source script is unavailable.');
      };
      const affected = new Map<ScheduleMap, Set<string>>();
      for (const [root, keys] of changed) {
        if (!scheduleMaps.includes(root as ScheduleMap)) {
          const id = parseScheduleNote(root);
          const established = id && (document.share.has(root) || known('scDays', id) || known('scStrips', id));
          if (!established || [...keys].some(key => key !== null)) {
            throw new Error('Schedule notes require a day or strip and plain text.');
          }
          try {
            validateTextContribution(scratch.getText(root), previousClocks, productionLimits.storedNote);
          } catch (error) {
            throw new Error('Schedule notes require plain text within the permitted update size. ' + (error as Error).message);
          }
          continue;
        }
        const map = root as ScheduleMap;
        const ids = new Set<string>();
        affected.set(map, ids);
        const values = scratch.getMap(map);
        const prior = document.share.get(map);
        for (const key of keys) {
          if (key === null) throw new Error('Schedule maps only accept field operations.');
          const parts = decodeTuple(key, 3);
          if (parts) ids.add(parts[0]);
          const original = prior?._map.get(key);
          const removed = original && !original.deleted && (!values.has(key) ||
            values._map.get(key)?.id.client !== original.id.client || values._map.get(key)?.id.clock !== original.id.clock);
          if (removed && parts?.[1] === 'duplicateOrder') throw new Error('Schedule duplicate order is server-managed.');
          if (removed && owners && owners.get(original.id.client)?.id !== userId) {
            throw new Error('Cannot remove another session’s schedule operation.');
          }
          if (!values.has(key)) continue;
          const operation = readOperation(scheduleSchema, map, key, values.get(key));
          if (!operation) throw new Error('Invalid Schedule field operation.');
          const { id, field: keyName, version: { v, operationId } } = operation;
          const previous = before.maps.get(map)?.get(id)?.get(keyName)?.find(op => op.operationId === operationId);
          if (previous && (JSON.stringify(previous.v) !== JSON.stringify(v) ||
            previous.t !== operation.version.t || previous.writer !== operation.version.writer)) {
            throw new Error('Schedule field operations are immutable.');
          }
          if (keyName === 'duplicateOrder' && !previous) throw new Error('Schedule duplicate order is server-managed.');
          if (keyName === 'docId') checkScript(v as string);
          if (keyName === 'sceneRef' && v !== null) checkScript((v as SceneRef).docId);
          if (keyName === 'scheduleId') {
            if (!known('scSchedules', v as string)) throw new Error('Schedule is unavailable.');
            const owner = field<string>(before.maps.get(map)!, id, 'scheduleId');
            if (owner && owner !== v) throw new Error('Schedule ownership is immutable.');
          }
          if (keyName === 'placement') {
            const { parentId } = v as Placement;
            if (parentId && !known(map === 'scDays' ? 'scSchedules' : 'scDays', parentId)) {
              throw new Error('Schedule destination is unavailable.');
            }
            if (parentId && map === 'scStrips' && crossSchedule(parentId, field(strips, id, 'scheduleId'))) {
              throw new Error('Strip belongs to another schedule.');
            }
          }
        }
      }
      for (const [map, ids] of affected) {
        const index = after.maps.get(map)!, old = before.maps.get(map)!;
        for (const id of ids) {
          if (!index.has(id)) continue;
          if (scheduleMaps.some(other => other !== map && after.maps.get(other)?.has(id))) throw new Error('Schedule identity is already in use.');
          const scheduleId = field<string>(index, id, 'scheduleId');
          const oldSchedule = field<string>(old, id, 'scheduleId');
          if (scheduleId && oldSchedule && scheduleId !== oldSchedule) throw new Error('Schedule ownership is immutable.');
          const parent = field<Placement>(index, id, 'placement')?.parentId ?? null;
          if (map === 'scDays' && parent && scheduleId && parent !== scheduleId) throw new Error('Day belongs to another schedule.');
          if (map === 'scStrips' && parent && crossSchedule(parent, scheduleId)) throw new Error('Strip belongs to another schedule.');
        }
      }
    } finally { scratch.destroy(); }
  };
}

export const isScheduleTextRoot = (root: string) => parseScheduleNote(root) !== null;
