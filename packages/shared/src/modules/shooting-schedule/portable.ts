import * as Y from 'yjs';
import type { Doc } from 'yjs';
import type { PortableContext } from '../../extensions/portable.js';
import {
  boundedInteger, plainProductionText, compareBytewise, decodeTuple, operationId, plainObject, productionId, productionLimits,
  readOperation, tupleKey, type Operation,
} from '@inkwell/shared/kernel';
import { sceneIdsInOrder } from '@inkwell/shared/modules/breakdown';
import { parseScheduleNote, readScheduleRegisters, scheduleMaps, scheduleNoteRoot, scheduleSchema, type SceneRef, type ScheduleMap } from './schema.js';

type Row = [ScheduleMap, string, Operation];
export type PortableSchedule = {
  version: 1; docId: string | null; rows: Row[]; notes: [string, string][]; scenes: [string, number][]; partial: string[];
  provenance?: [string, string][];
};
export const scheduleProvenance = 'importedScheduleIds';

export function parseSchedule(raw: unknown): PortableSchedule {
  const fail = () => { throw new Error('Invalid Shooting Schedule data. Export a new copy from the original project.'); };
  if (!plainObject(raw) || raw.version !== 1 || (raw.docId !== null && !productionId(raw.docId)) ||
    (raw.provenance !== undefined && !Array.isArray(raw.provenance)) || !Array.isArray(raw.rows) || !Array.isArray(raw.notes) || !Array.isArray(raw.scenes) || !Array.isArray(raw.partial)) return fail();
  const keys = new Set<string>(), ids = new Map<string, Set<string>>();
  const counts = new Map<string, number>();
  const registers = new Map<string, Set<string>>();
  const refs: Array<readonly [string, string]> = [];
  for (const row of raw.rows) {
    if (!Array.isArray(row) || row.length !== 3) return fail();
    const [map, key, op] = row;
    if (!scheduleMaps.includes(map) || typeof key !== 'string') return fail();
    const decoded = readOperation(scheduleSchema, map, key, op);
    if (!decoded) return fail();
    const unique = tupleKey([map, key]);
    if (keys.has(unique)) return fail();
    keys.add(unique);
    let entities = ids.get(map);
    if (!entities) ids.set(map, entities = new Set());
    entities.add(decoded.id);
    const count = (counts.get(map) ?? 0) + 1;
    counts.set(map, count);
    if (entities.size > productionLimits.entities || count > productionLimits.operationsPerMap) return fail();
    const { field, version } = decoded;
    if (raw.docId !== null && ((field === 'docId' && version.v !== raw.docId) ||
      (field === 'sceneRef' && version.v !== null && (version.v as SceneRef).docId !== raw.docId))) return fail();
    if (field === 'scheduleId') refs.push(['scSchedules', version.v as string]);
    if (field === 'placement') {
      const parent = (version.v as { parentId: string | null }).parentId;
      if (parent) refs.push([map === 'scDays' ? 'scSchedules' : 'scDays', parent]);
    }
    let used = registers.get(decoded.id);
    if (!used) registers.set(decoded.id, used = new Set());
    used.add(map);
    if (used.size > 1) return fail();
  }
  // Dangling historical parents are valid Recovery data. A parent of the wrong
  // kind, however, would cross-address another entity.
  for (const [kind, id] of refs) if (registers.has(id) && !ids.get(kind)?.has(id)) return fail();
  const noteIds = new Set<string>(), sceneIds = new Set<string>(), ordinals = new Set<number>();
  for (const row of raw.notes) {
    if (!Array.isArray(row) || row.length !== 2 || !productionId(row[0]) || typeof row[1] !== 'string' ||
      row[1].length > productionLimits.hardStoredNote || noteIds.has(row[0]) ||
      (registers.has(row[0]) && !ids.get('scDays')?.has(row[0]) && !ids.get('scStrips')?.has(row[0]))) return fail();
    noteIds.add(row[0]);
  }
  if (noteIds.size > productionLimits.entities * 2) return fail();
  for (const row of raw.scenes) {
    if (!Array.isArray(row) || row.length !== 2 || !productionId(row[0]) || sceneIds.has(row[0]) ||
      !boundedInteger(row[1], 0, productionLimits.entities) || ordinals.has(row[1])) return fail();
    sceneIds.add(row[0]);
    ordinals.add(row[1]);
  }
  const provenance = new Set<string>();
  for (const row of raw.provenance ?? []) {
    if (!Array.isArray(row) || row.length !== 2 || typeof row[0] !== 'string' || !productionId(row[1]) || provenance.has(row[0])) return fail();
    const tuple = decodeTuple(row[0], 3) ?? decodeTuple(row[0], 4);
    if (!tuple || (raw.docId !== null && tuple[0] !== raw.docId) || (tuple.length === 4 && tuple[2] !== 'scene')) return fail();
    if (tuple.length === 3 && !registers.has(row[1]) && !noteIds.has(row[1])) return fail();
    provenance.add(row[0]);
    if (provenance.size > productionLimits.operationsPerMap) return fail();
  }
  if (raw.partial.some(id => !productionId(id) || !ids.get('scSchedules')?.has(id))) return fail();
  return raw as PortableSchedule;
}

export function collectSchedule(project: Doc, scope?: { docId: string; script: PortableContext['script'] }): PortableSchedule {
  const regs = readScheduleRegisters(project);
  if (regs.blocked || regs.invalid) throw new Error('Repair invalid Shooting Schedule data before exporting.');
  const strips = regs.maps.get('scStrips')!;
  const links = regs.maps.get('scScheduleScripts')!;
  const scheduleIds = new Set<string>(), partial = new Set<string>();
  const allowedStrips = new Set<string>(), allowedLinks = new Set<string>(), allowedDays = new Set<string>();
  if (scope) {
    for (const [id, fields] of strips) {
      const refs = fields.get('sceneRef') ?? [];
      if ((refs[0]?.v as SceneRef | null)?.docId !== scope.docId) continue;
      allowedStrips.add(id);
      for (const op of fields.get('scheduleId') ?? []) scheduleIds.add(op.v as string);
      for (const op of fields.get('placement') ?? []) {
        const parent = (op.v as { parentId: string | null }).parentId;
        if (parent) allowedDays.add(parent);
      }
    }
    for (const [id, fields] of links) {
      if (fields.get('docId')?.[0]?.v !== scope.docId) continue;
      allowedLinks.add(id);
      for (const op of fields.get('scheduleId') ?? []) scheduleIds.add(op.v as string);
    }
    for (const index of [links, strips]) for (const fields of index.values()) {
      const foreign = index === links ? fields.get('docId')?.some(op => op.v !== scope.docId) :
        fields.get('sceneRef')?.some(op => op.v && (op.v as SceneRef).docId !== scope.docId);
      if (foreign) for (const op of fields.get('scheduleId') ?? []) if (scheduleIds.has(op.v as string)) partial.add(op.v as string);
    }
    for (const [id, fields] of regs.maps.get('scDays')!) {
      if (fields.get('scheduleId')?.some(op => scheduleIds.has(op.v as string) && !partial.has(op.v as string))) allowedDays.add(id);
    }
    for (const [id, fields] of strips) {
      if (fields.get('kind')?.[0]?.v === 'banner' && fields.get('scheduleId')?.some(op => scheduleIds.has(op.v as string) && !partial.has(op.v as string))) allowedStrips.add(id);
    }
  }

  const rows: Row[] = [];
  const allowed = { scSchedules: scheduleIds, scScheduleScripts: allowedLinks, scDays: allowedDays, scStrips: allowedStrips };
  for (const [map, index] of regs.maps) for (const [id, fields] of index) {
    if (scope && !allowed[map as ScheduleMap].has(id)) continue;
    for (const [field, versions] of fields) for (const { operationId, ...op } of versions) {
      if (scope && ((field === 'docId' && op.v !== scope.docId) ||
        (field === 'sceneRef' && op.v !== null && (op.v as SceneRef).docId !== scope.docId))) continue;
      if (scope && field === 'primaryLocationId') continue;
      if (scope && field === 'review') {
        const refHistory = fields.get('sceneRef') ?? [];
        const authorized = refHistory.find(ref => ref.t < op.t || (ref.t === op.t && ref.writer <= op.writer));
        if (authorized && (authorized.v as SceneRef | null)?.docId !== scope.docId) continue;
      }
      rows.push([map as ScheduleMap, tupleKey([id, field, operationId]), structuredClone(op)]);
    }
  }
  const notes: PortableSchedule['notes'] = [];
  for (const root of project.share.keys()) {
    const id = parseScheduleNote(root);
    if (!id || (scope && (!allowedStrips.has(id) && !allowedDays.has(id)))) continue;
    const daySchedule = regs.maps.get('scDays')?.get(id)?.get('scheduleId')?.[0]?.v;
    if (scope && typeof daySchedule === 'string' && partial.has(daySchedule)) continue;
    const text = plainProductionText(project, root);
    if (!text) throw new Error('Repair invalid Shooting Schedule notes before exporting.');
    if (text.length) notes.push([id, text.toString()]);
  }
  const referenced = new Set<string>();
  if (scope) for (const id of allowedStrips) {
    for (const operation of strips.get(id)?.get('sceneRef') ?? []) {
      const ref = operation.v as SceneRef | null;
      if (ref?.docId === scope.docId) referenced.add(ref.sceneId);
    }
  }
  const collected = new Set(rows.map(([, key]) => decodeTuple(key, 3)![0]));
  for (const [id] of notes) collected.add(id);
  const provenance = [...project.getMap<string>(scheduleProvenance)].filter(([key, id]) => {
    const tuple = decodeTuple(key, 3) ?? decodeTuple(key, 4);
    if (!tuple || (scope && tuple[0] !== scope.docId)) return false;
    return tuple.length === 3 ? collected.has(id) : !scope || referenced.has(id);
  });
  return parseSchedule({
    version: 1, docId: scope?.docId ?? null, rows, notes, partial: [...partial].filter(id => regs.maps.get('scSchedules')?.has(id)), provenance,
    scenes: scope ? sceneIdsInOrder(scope.script).flatMap((id, index) => referenced.has(id) ? [[id, index] as [string, number]] : []) : [],
  });
}

function scheduleEntityIds(block: PortableSchedule) {
  const originals = new Set<string>();
  for (const [, key, op] of block.rows) {
    const [id, field] = decodeTuple(key, 3)!;
    originals.add(id);
    if (field === 'scheduleId') originals.add(op.v as string);
    if (field === 'placement') {
      const parent = (op.v as { parentId: string | null }).parentId;
      if (parent) originals.add(parent);
    }
  }
  for (const [id] of block.notes) originals.add(id);
  return originals;
}

function allocateOrderedIds(ids: Map<string, string>, originals: Iterable<string>) {
  // Preserve the relative order of fresh IDs for equal placement ranks.
  const ordered = [...originals].filter(id => !ids.has(id)).sort(compareBytewise);
  const replacements = ordered.map(() => crypto.randomUUID()).sort(compareBytewise);
  ordered.forEach((id, index) => ids.set(id, replacements[index]));
}

function install(project: Doc, block: PortableSchedule, entity: (id: string) => string, source: (ref: SceneRef) => SceneRef, existingNotes?: ReadonlySet<string>, preserve: ReadonlySet<string> = new Set(), remapStrips = false) {
  const stripIds = new Map<string, string>();
  const orderedStrips = new Set<string>();
  for (const [map, key, op] of block.rows) {
    const [id, field, operation] = decodeTuple(key, 3)!;
    if (preserve.has(id)) continue;
    if (remapStrips && map === 'scStrips') {
      if (entity(id) !== id && field === 'exists') {
        const previous = stripIds.get(id);
        if (!previous || compareBytewise(operation, previous) < 0) stripIds.set(id, operation);
      }
      if (field === 'duplicateOrder') orderedStrips.add(id);
    }
    let v = op.v;
    if (field === 'scheduleId') v = entity(v as string);
    if (field === 'placement') {
      const placement = v as { parentId: string | null; rank: string };
      v = { ...placement, parentId: placement.parentId === null ? null : entity(placement.parentId) };
    }
    if (field === 'docId') v = source({ docId: v as string, sceneId: '' }).docId;
    if (field === 'sceneRef' && v !== null) v = source(v as SceneRef);
    const target = project.getMap(map), targetKey = tupleKey([entity(id), field, operation]);
    if (!target.has(targetKey)) target.set(targetKey, { ...op, v });
  }
  // Legacy strips use their ID as the duplicate tie-break. Carry that value
  // forward even when merge must reuse previously allocated destination IDs.
  const strips = project.getMap('scStrips');
  for (const [id, operation] of stripIds) {
    if (!orderedStrips.has(id)) {
      const key = tupleKey([entity(id), 'duplicateOrder', operation]);
      if (!strips.has(key)) strips.set(key, { v: id, t: 0, writer: 'import' });
    }
  }
  for (const [id, body] of block.notes) {
    if (preserve.has(id)) continue;
    const mappedId = entity(id);
    const root = scheduleNoteRoot(mappedId);
    if (existingNotes?.has(mappedId) || (existingNotes && project.share.has(root))) continue;
    const text = project.getText(root);
    if (!text.length && body) text.insert(0, body);
  }
}

function remove(project: Doc, block: PortableSchedule, preserve: ReadonlySet<string> = new Set()) {
  for (const [map, key] of block.rows) {
    if (!preserve.has(decodeTuple(key, 3)![0])) project.getMap(map).delete(key);
  }
  for (const [id] of block.notes) {
    if (preserve.has(id)) continue;
    const text = project.getText(scheduleNoteRoot(id));
    if (text.length) text.delete(0, text.length);
  }
}

function applyScriptSchedule(ctx: PortableContext, value: PortableSchedule, mode: 'merge' | 'replace') {
  if (value.docId === null) throw new Error('A script import needs a script-scoped Shooting Schedule.');
  const imported = ctx.project.getMap<string>(scheduleProvenance);
  const sameScript = value.docId === ctx.docId;
  const local = mode === 'replace' || sameScript ? collectSchedule(ctx.project, ctx) : null;
  const prior = mode === 'replace' ? local : null;
  const current = readScheduleRegisters(ctx.project).maps;
  const selfRestore = prior !== null && sameScript;
  const sharedBoards = new Set(local?.partial);
  if (sameScript) {
    for (const [map, ownerField] of [['scScheduleScripts', 'docId'], ['scStrips', 'sceneRef']] as const) {
      for (const fields of current.get(map)!.values()) {
        const ownerValue = fields.get(ownerField)?.[0]?.v;
        const owner = ownerField === 'docId' ? ownerValue : (ownerValue as SceneRef | null)?.docId;
        if (owner && owner !== ctx.docId) {
          for (const op of fields.get('scheduleId') ?? []) sharedBoards.add(op.v as string);
        }
      }
    }
  }
  const preserved = new Set(sharedBoards);
  for (const [id, fields] of current.get('scDays')!) {
    if (fields.get('scheduleId')?.some(op => sharedBoards.has(op.v as string))) preserved.add(id);
  }
  if (sameScript) {
    const banners = new Set(value.rows.flatMap(([map, key, op]) => {
      const [id, field] = decodeTuple(key, 3)!;
      return map === 'scStrips' && field === 'kind' && op.v === 'banner' ? [id] : [];
    }));
    for (const [map, key, op] of value.rows) {
      const [id, field] = decodeTuple(key, 3)!;
      if (map === 'scStrips' && field === 'scheduleId' && banners.has(id) && sharedBoards.has(op.v as string)) preserved.add(id);
    }
  }

  const next = new Map<string, string>();
  const owned = new Set(local?.rows.map(([, key]) => decodeTuple(key, 3)![0]));
  const occupied = (id: string) => [...current.values()].some(map => map.has(id));
  const originals = scheduleEntityIds(value);
  for (const id of originals) {
    const remembered = imported.get(tupleKey([ctx.docId, value.docId, id]));
    if (sameScript && (preserved.has(id) || owned.has(id) || (selfRestore && !occupied(id)))) {
      next.set(id, id);
    } else if (productionId(remembered) && !preserved.has(remembered) &&
      (!selfRestore || owned.has(remembered) || !occupied(remembered))) {
      next.set(id, remembered);
    }
  }
  allocateOrderedIds(next, originals);
  const entity = (id: string) => next.get(id)!;
  const sceneIds = sceneIdsInOrder(ctx.script), ordinals = new Map(value.scenes);
  const orphanIds = new Map<string, string>();
  const source = (ref: SceneRef): SceneRef => {
    if (!ref.sceneId) return { docId: ctx.docId, sceneId: '' };
    const index = ordinals.get(ref.sceneId);
    const mapped = index === undefined ? undefined : sceneIds[index];
    let id = mapped ?? orphanIds.get(ref.sceneId);
    if (!id) {
      const key = tupleKey([ctx.docId, value.docId!, 'scene', ref.sceneId]);
      const remembered = imported.get(key);
      id = operationId(remembered) ? remembered : crypto.randomUUID();
      orphanIds.set(ref.sceneId, id);
    }
    return { docId: ctx.docId, sceneId: id };
  };
  const existing = mode === 'merge' ? current : undefined;
  const existingNotes = existing ? new Set([...existing.get('scDays')!.keys(), ...existing.get('scStrips')!.keys()]) : undefined;
  ctx.project.transact(() => {
    if (prior) remove(ctx.project, prior, preserved);
    install(ctx.project, value, entity, source, existingNotes, sameScript ? preserved : undefined, true);
    for (const [key, oldTarget] of value.provenance ?? []) {
      const tuple = decodeTuple(key, 3) ?? decodeTuple(key, 4);
      if (!tuple) continue;
      tuple[0] = ctx.docId;
      const targetKey = tupleKey(tuple);
      if (imported.has(targetKey)) continue;
      const target = tuple.length === 3 ? entity(oldTarget) : source({ docId: value.docId!, sceneId: oldTarget }).sceneId;
      imported.set(targetKey, target);
    }
    for (const [old, id] of next) imported.set(tupleKey([ctx.docId, value.docId!, old]), id);
    for (const [old, id] of orphanIds) imported.set(tupleKey([ctx.docId, value.docId!, 'scene', old]), id);
  });
}

export function restoreSchedule(ctx: PortableContext, value: PortableSchedule, mode: 'merge' | 'replace') {
  const scratch = new Y.Doc();
  try {
    const vector = Y.encodeStateVector(ctx.project);
    Y.applyUpdate(scratch, Y.encodeStateAsUpdate(ctx.project));
    applyScriptSchedule({ ...ctx, project: scratch }, value, mode);
    if (readScheduleRegisters(scratch).blocked) throw new Error('Shooting Schedule storage limit reached. Split the source schedule into smaller imports.');
    Y.applyUpdate(ctx.project, Y.encodeStateAsUpdate(scratch, vector));
  } finally { scratch.destroy(); }
}

/** Restore the module block from a private project archive. Older archives omit it. */
export function restoreScheduleArchive(project: Doc, raw: unknown) {
  if (raw === undefined) return;
  const block = parseSchedule(raw);
  if (block.docId !== null) throw new Error('Expected a project Shooting Schedule archive.');
  const current = collectSchedule(project);
  project.transact(() => {
    remove(project, current);
    install(project, block, id => id, ref => ref);
    const provenance = project.getMap<string>(scheduleProvenance);
    provenance.clear();
    for (const [key, id] of block.provenance ?? []) provenance.set(key, id);
  });
}

export function duplicateSchedule(source: Doc, target: Doc, docIds: ReadonlyMap<string, string>, onRemap?: (oldId: string, newId: string) => void, remapOrphan?: (id: string) => string) {
  const block = collectSchedule(source);
  const ids = new Map<string, string>(), orphanDocs = new Map<string, string>();
  const mapId = (map: Map<string, string>, id: string) => {
    let newId = map.get(id);
    if (!newId) map.set(id, newId = crypto.randomUUID());
    return newId;
  };
  allocateOrderedIds(ids, scheduleEntityIds(block));

  target.transact(() => {
    remove(target, block);
    install(target, block, id => mapId(ids, id), ref => ({ ...ref, docId: docIds.get(ref.docId) ?? remapOrphan?.(ref.docId) ?? mapId(orphanDocs, ref.docId) }), undefined, undefined, true);
    const provenance = target.getMap<string>(scheduleProvenance);
    for (const [key, id] of source.getMap<string>(scheduleProvenance)) {
      provenance.delete(key);
      const tuple = decodeTuple(key, 3) ?? decodeTuple(key, 4);
      if (!tuple || !docIds.has(tuple[0]) || !productionId(id)) continue;
      tuple[0] = docIds.get(tuple[0])!;
      provenance.set(tupleKey(tuple), tuple.length === 4 ? id : mapId(ids, id));
    }
  });
  for (const [oldId, newId] of ids) onRemap?.(oldId, newId);
}
