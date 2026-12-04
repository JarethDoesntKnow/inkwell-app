import type { Doc } from 'yjs';
import {
  boundedInteger, isLocalDate, isLocalTime, isTimeZone, operationId, own, plainObject, productionId,
  productionTextRoot, readOperationMaps, readProductionTextRoot, type LocalTime, type RegisterIndex,
} from '@inkwell/shared/kernel';
import type { SceneSnapshot } from '@inkwell/shared/modules/breakdown';
import type { ScheduleCast } from '@inkwell/shared/modules/shooting-schedule';
import { isPosition } from '../../production/positions.js';

export type DaySource = {
  dayId: string; date: string | null; timezone: string; unit: string; dayLabel: string; sourceHash: string;
  scenes: { stripId: string; docId: string; sceneId: string; number: string; heading: string; eighths: number | null; review: SceneSnapshot | null }[];
  cast: ScheduleCast[];
  primaryLocation: { id: string | null; name: string; address: string } | null;
};
export type WeatherSnapshot = {
  source: 'manual' | 'provider'; provider: string | null; observedAt: string | null; fetchedAt: string | null;
  forecastDate: string; timezone: string; summary: string; lowC: number | null; highC: number | null;
  precipProbability: number | null; windKph: number | null; attribution: string; stale: boolean;
};
export type Placement = { parentId: string; rank: string };
export type WeatherMode = 'manual' | 'provider' | 'unavailable';
export type RecipientTimes = Record<typeof timeFields[number], LocalTime | null>;

const str = (max: number) => (v: unknown) => typeof v === 'string' && v.length <= max;
const name = str(120), short = str(2_000), heading = str(500);
const bool = (v: unknown) => typeof v === 'boolean';
const nullable = (check: (v: unknown) => boolean) => (v: unknown) => v === null || check(v);
const idOrNull = nullable(productionId);
const oneOf = (...values: string[]) => (v: unknown) => typeof v === 'string' && values.includes(v);
type Check = (v: unknown) => boolean;
const shape = (fields: Record<string, Check>) => (v: unknown) =>
  plainObject(v) && Object.keys(v).length === Object.keys(fields).length &&
  Object.entries(fields).every(([key, check]) => check(own(v, key)));
const list = (check: Check) => (v: unknown) => Array.isArray(v) && v.length <= 20_000 && v.every(check);
const range = (min: number, max: number) => nullable(v => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max);
const timestamp = nullable(v => typeof v === 'string' && v.length <= 30 && Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString() === v);
const review = nullable(v => shape({ number: short, heading, hash: name, ...(plainObject(v) && own(v, 'omitted') !== undefined ? { omitted: bool } : {}) })(v));
export const isDaySource = shape({
  dayId: productionId, date: nullable(isLocalDate), timezone: isTimeZone, unit: name, dayLabel: name, sourceHash: name,
  scenes: list(shape({ stripId: productionId, docId: productionId, sceneId: productionId, number: short, heading,
    eighths: nullable(v => boundedInteger(v, 0, 1_000_000)), review })),
  cast: list(shape({ key: productionId, name: short, characterId: idOrNull })),
  primaryLocation: nullable(shape({ id: idOrNull, name: short, address: short })),
}) as (v: unknown) => v is DaySource;
export const isWeather = shape({
  source: oneOf('manual', 'provider'), provider: nullable(name), observedAt: timestamp, fetchedAt: timestamp,
  forecastDate: isLocalDate, timezone: isTimeZone, summary: short, lowC: range(-100, 70), highC: range(-100, 70),
  precipProbability: range(0, 1), windKph: range(0, 500), attribution: short, stale: bool,
}) as (v: unknown) => v is WeatherSnapshot;
const time = nullable(isLocalTime);
const placement = shape({ parentId: productionId, rank: isPosition });
const approvalDetails = { label: name, phone: short, email: short };
const approval = (value: unknown) => {
  if (!plainObject(value) || own(value, 'basis') === undefined) return shape(approvalDetails)(value);
  return shape({ ...approvalDetails, basis: v => Array.isArray(v) && v.length === 4 && v.every(nullable(operationId)) })(value);
};
export const publicContactFields = ['label', 'phone', 'email', 'contactId'] as const;
export const publicContactBasis = (index: RegisterIndex, id: string) =>
  publicContactFields.map(field => index.get(id)?.get(field)?.[0]?.operationId ?? null);
const row = { exists: bool, sheetId: productionId, placement };
export const timeFields = ['call', 'makeup', 'costume', 'transport', 'ready'] as const;
export const callSheetSchema = {
  csSheets: { exists: bool, dayId: productionId, title: name, status: oneOf('draft', 'archived'),
    source: isDaySource, sourceWarnings: list(short), generalCall: time, weatherMode: oneOf('manual', 'provider', 'unavailable'), weather: nullable(isWeather), weatherSite: nullable(name) },
  csRecipients: { ...row, contactId: idOrNull, displayName: name, department: name, job: name, phone: short, email: short,
    call: time, makeup: time, costume: time, transport: time, ready: time, contactSnapshotHash: nullable(name) },
  csRecipientCharacters: { exists: bool, recipientId: productionId, characterId: productionId },
  csLocations: { ...row, locationId: idOrNull, kind: oneOf('set', 'base', 'parking', 'hospital', 'other'),
    label: name, address: short, directions: short, phone: short },
  csPublicContacts: { ...row, contactId: idOrNull, label: name, phone: short, email: short, approved: bool, approval: nullable(approval) },
};
export type CallSheetMap = keyof typeof callSheetSchema;
export type RowMap = 'csRecipients' | 'csLocations' | 'csPublicContacts';
export const callSheetMaps = Object.keys(callSheetSchema) as CallSheetMap[];
export const readCallSheetRegisters = (doc: Doc) => readOperationMaps(doc, callSheetSchema);
export function field<T>(index: RegisterIndex, id: string, name: string): T | undefined {
  return index.get(id)?.get(name)?.[0]?.v as T | undefined;
}
export const sheetText = (id: string, field: 'notices' | 'privateNotes' | 'instructions') => productionTextRoot('callsheets', id, field);
export function parseSheetText(root: string): { id: string; field: Parameters<typeof sheetText>[1] } | null {
  const parts = readProductionTextRoot(root);
  if (parts?.[0] !== 'callsheets') return null;
  const [, id, field] = parts;
  return field === 'notices' || field === 'privateNotes' || field === 'instructions' ? { id, field } : null;
}

export const acceptedFields = {
  csSheets: {
    source: 'source snapshots', sourceWarnings: 'source snapshots', generalCall: 'general calls',
    weather: 'weather', weatherMode: 'weather', weatherSite: 'weather',
  },
  csRecipients: { contactSnapshotHash: 'recipient contact snapshots' },
  csPublicContacts: { approval: 'public contact approvals', approved: 'public contact approvals' },
} satisfies Partial<Record<CallSheetMap, Record<string, string>>>;

export function acceptedField(map: string, field: string): string | undefined {
  const fields = Object.getOwnPropertyDescriptor(acceptedFields, map)?.value;
  return fields && Object.getOwnPropertyDescriptor(fields, field)?.value;
}

export const acceptanceConflictWarning = (label: string) => 'Conflicting concurrent ' + label + '. Review the draft.';
