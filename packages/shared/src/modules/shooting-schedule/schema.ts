import {
  boundedInteger, isLocalDate, isLocalTime, isTimeZone, own, plainObject, productionId, productionLimits,
  productionTextRoot, readProductionTextRoot, readOperationMaps, type RegisterIndex,
} from '@inkwell/shared/kernel';
import type { SceneSnapshot } from '@inkwell/shared/modules/breakdown';
import { isPosition } from '../../production/positions.js';
import type { Doc } from 'yjs';

export type Placement = { parentId: string | null; rank: string };
export type SceneRef = { docId: string; sceneId: string };
export type BannerKind = 'meal' | 'move' | 'other';
const string = (max: number) => (v: unknown): v is string => typeof v === 'string' && v.length <= max;
const name = string(productionLimits.name);
const short = string(productionLimits.shortText);
const exists = (v: unknown) => typeof v === 'boolean';
const nullable = (fn: (v: unknown) => boolean) => (v: unknown) => v === null || fn(v);
const integer = (v: unknown) => boundedInteger(v, 0, 1_000_000);
const exact = (v: unknown, length: number): v is Record<string, unknown> => plainObject(v) && Object.keys(v).length === length;

export function isPlacement(v: unknown): v is Placement {
  return exact(v, 2) && nullable(productionId)(own(v, 'parentId')) && isPosition(own(v, 'rank'));
}
export function isSceneRef(v: unknown): v is SceneRef {
  return exact(v, 2) && productionId(own(v, 'docId')) && productionId(own(v, 'sceneId'));
}
export function isSnapshot(v: unknown): v is SceneSnapshot {
  if (!plainObject(v)) return false;
  const omitted = own(v, 'omitted');
  return Object.keys(v).length === (omitted === undefined ? 3 : 4) && (omitted === undefined || exists(omitted))
    && short(own(v, 'number')) && string(productionLimits.heading)(own(v, 'heading')) && name(own(v, 'hash'));
}

export const scheduleSchema = {
  scSchedules: { exists, name, placement: (v: unknown) => isPlacement(v) && v.parentId === null },
  scScheduleScripts: { exists, scheduleId: productionId, docId: productionId },
  scDays: {
    exists, scheduleId: productionId, placement: (v: unknown) => isPlacement(v) && v.parentId !== null,
    label: name, date: nullable(isLocalDate), timezone: isTimeZone, unit: name,
    generalCall: nullable(isLocalTime), primaryLocationId: nullable(productionId),
  },
  scStrips: {
    exists, scheduleId: productionId, kind: (v: unknown) => v === 'scene' || v === 'banner',
    placement: isPlacement, sceneRef: nullable(isSceneRef), segmentLabel: name, duplicateOrder: productionId,
    bannerKind: (v: unknown) => v === null || v === 'meal' || v === 'move' || v === 'other',
    label: short, review: nullable(isSnapshot), pageEighthsOverride: nullable(integer), estimateMinutes: nullable(integer),
  },
};
export type ScheduleMap = keyof typeof scheduleSchema;
export const scheduleMaps = Object.keys(scheduleSchema) as ScheduleMap[];
export const scheduleNoteRoot = (id: string) => productionTextRoot('schedule', id, 'notes');
export function parseScheduleNote(root: string) {
  const parts = readProductionTextRoot(root);
  return parts?.[0] === 'schedule' && parts[2] === 'notes' ? parts[1] : null;
}
export const readScheduleRegisters = (doc: Doc) => readOperationMaps(doc, scheduleSchema);
export function field<T>(index: RegisterIndex, id: string, name: string): T | undefined {
  return index.get(id)?.get(name)?.[0]?.v as T | undefined;
}
