import type { Doc } from 'yjs';
import { decodeTuple } from '@inkwell/shared/kernel';
import { field, parseScheduleNote, readScheduleRegisters, scheduleMaps, type ScheduleMap, type SceneRef } from './schema.js';
import { scheduleProvenance } from './portable.js';

export function scheduleScopes(project: Doc) {
  const regs = readScheduleRegisters(project).maps;
  const stripOwners = new Map<string, string>(), linkOwners = new Map<string, string>();
  const docs = new Map<string, Set<string>>();
  for (const map of ['scScheduleScripts', 'scStrips'] as const) {
    const index = regs.get(map)!;
    for (const id of index.keys()) {
      const ref = map === 'scScheduleScripts' ? field<string>(index, id, 'docId') : field<SceneRef>(index, id, 'sceneRef')?.docId;
      const schedule = field<string>(index, id, 'scheduleId');
      if (!ref) continue;
      (map === 'scScheduleScripts' ? linkOwners : stripOwners).set(id, ref);
      if (!schedule) continue;
      let group = docs.get(schedule);
      if (!group) docs.set(schedule, group = new Set());
      group.add(ref);
    }
  }
  const owner = (schedule: string | undefined) => {
    const group = schedule && docs.get(schedule);
    return group && group.size === 1 ? [...group][0] : null;
  };
  const days = regs.get('scDays')!, strips = regs.get('scStrips')!;
  const stripOwner = (id: string) => stripOwners.get(id) ?? owner(field<string>(strips, id, 'scheduleId'));
  const dayOwner = (id: string) => owner(field<string>(days, id, 'scheduleId'));
  return (root: string, key: string | null) => {
    if (key === null) {
      const id = parseScheduleNote(root);
      return id ? stripOwner(id) ?? dayOwner(id) : null;
    }
    if (root === scheduleProvenance) return (decodeTuple(key, 3) ?? decodeTuple(key, 4))?.[0] ?? null;
    if (!scheduleMaps.includes(root as ScheduleMap)) return null;
    const id = decodeTuple(key, 3)?.[0];
    if (!id) return null;
    if (root === 'scStrips') return stripOwner(id);
    if (root === 'scScheduleScripts') return linkOwners.get(id) ?? null;
    if (root === 'scDays') return dayOwner(id);
    return owner(id);
  };
}
