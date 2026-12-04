import { compareImageChoices, hasSequenceContent, productionLimits } from '../../production/registers.js';
import * as Y from 'yjs';
import { compare, isPosition } from '../../production/positions.js';
export { compare, positionBetween, jitteredPositionBetween, spacePositionsAt, reorderPositions } from '../../production/positions.js';

export const shotMaps = ['shotFields', 'shotRefFields', 'shotImageFields', 'productionReviews'] as const;
export const productionMaps = [...shotMaps, 'storyboardFields', 'frameFields'] as const;
export type ProductionMap = typeof productionMaps[number];
export type Scalar = string | number | boolean | null;
export type FieldWrite = readonly [ProductionMap, string, string, Scalar];
type Clock = [number, number];
type Envelope = { v: Scalar; t: Clock; w: string; after?: string; chosenAt?: number };
type Winner = Envelope & { operation: string };
type Fields = Map<string, Scalar>;
export const presets = {
  size: ['unspecified', 'ECU', 'CU', 'MCU', 'MS', 'MLS', 'WS', 'EWS'],
  angle: ['unspecified', 'eye', 'high', 'low', 'overhead', 'dutch', 'ground'],
  movement: ['unspecified', 'static', 'pan', 'tilt', 'dolly', 'truck', 'pedestal', 'handheld', 'steadicam', 'gimbal', 'crane', 'zoom'],
} as const;
export const equipment = ['equipment.camera', 'equipment.support', 'equipment.lighting', 'equipment.other'] as const;
export const limits = { shots: 10_000, refs: 100_000, images: 20, frames: 100_000, assets: 10_000, selection: 100 };
export const key = (parts: readonly string[]) => JSON.stringify(parts);
export const isId = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 120;
export const isUuid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);

export function parseKey(raw: string, length: number): string[] | null {
  if (raw.length > length * 730 + 2) return null;
  try {
    const parts: unknown = JSON.parse(raw);
    return Array.isArray(parts) && parts.length === length && parts.every(isId) && key(parts) === raw ? parts : null;
  } catch {
    return null;
  }
}

export function parseProvenanceKey(raw: string): [string, string, string, string] | null {
  if (raw.length > 4 * 730 + 2) return null;
  try {
    const parts: unknown = JSON.parse(raw);
    if (
      Array.isArray(parts) &&
      parts.length === 4 &&
      isId(parts[0]) &&
      typeof parts[1] === 'string' && parts[1].length <= 120 &&
      isId(parts[2]) &&
      isId(parts[3]) &&
      key(parts) === raw
    ) {
      return parts as [string, string, string, string];
    }
    return null;
  } catch {
    return null;
  }
}

const string = (value: unknown, max: number) => typeof value === 'string' && value.length <= max;
const int = (value: unknown, max: number): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max;

export function validField(map: ProductionMap, field: string, v: unknown): v is Scalar {
  if (field === 'exists' || (field === 'deleted' && map !== 'productionReviews' && map !== 'storyboardFields')) return typeof v === 'boolean';
  if (field === 'position' && map !== 'productionReviews' && map !== 'storyboardFields') return isPosition(v);
  if (map === 'shotFields') {
    if (field === 'title') return string(v, 120);
    if (field === 'sourceSceneId') return isId(v);
    if (field === 'anchorGeneration') return isUuid(v);
    if (field === 'reviewId') return v === null || isUuid(v);
    const choices = Object.getOwnPropertyDescriptor(presets, field)?.value as readonly string[] | undefined;
    if (choices) return typeof v === 'string' && choices.includes(v);
    if (equipment.some(name => name === field)) return string(v, 500);
    if (field === 'lensMm') return v === null || (typeof v === 'number' && v >= 1 && v <= 2000);
    return field === 'estimatedMinutes' && (v === null || int(v, 1440));
  }
  if (map === 'storyboardFields') return field === 'title' && string(v, 120);
  if (map === 'shotRefFields' && field === 'lineId') return isId(v);
  if (map === 'shotRefFields' && field === 'generation') return isUuid(v);
  if (map === 'shotImageFields' || map === 'frameFields') {
    if (field === 'assetId') return isUuid(v) || (map === 'frameFields' && v === null);
  }
  if (field === 'shotId') return isId(v);
  if (map !== 'productionReviews') return false;
  if (field === 'anchorGeneration') return isUuid(v);
  if (field === 'complete' || field === 'scene.omitted' || field === 'scene.present') return typeof v === 'boolean';
  if (field === 'scene.number' || field === 'scene.hash') return string(v, 120);
  if (field === 'scene.heading') return string(v, 20_000);
  const [, id, kind] = /^line\/([^/]+)\/(present|sceneId|type|hash|order|text)$/.exec(field) ?? [];
  if (!isUuid(id)) return false;
  if (kind === 'present') return typeof v === 'boolean';
  if (kind === 'sceneId') return isId(v);
  if (kind === 'text') return string(v, 2000);
  if (kind === 'order') return int(v, 1_000_000);
  return string(v, 120);
}

const own = (object: object, name: string): unknown => Object.getOwnPropertyDescriptor(object, name)?.value;
const clockOrder = (a: Clock, b: Clock) => a[0] - b[0] || a[1] - b[1];
const writeOrder = (a: Winner, b: Winner) => clockOrder(a.t, b.t) || compare(a.w, b.w) || compare(a.operation, b.operation);
export function readFieldEnvelope(raw: unknown, map: ProductionMap, field: string): Envelope | null {
  if (!raw || typeof raw !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(raw))) return null;
  const v = own(raw, 'v'), t = own(raw, 't'), w = own(raw, 'w');
  if (!validField(map, field, v) || !isId(w) || !Array.isArray(t) || t.length !== 2) return null;
  const after = own(raw, 'after');
  if (after !== undefined && (map !== 'frameFields' || field !== 'assetId' || !isUuid(after))) return null;
  const chosenAt = own(raw, 'chosenAt');
  if (chosenAt !== undefined && (!after || !int(chosenAt, Number.MAX_SAFE_INTEGER))) return null;
  const ms = own(t, '0'), counter = own(t, '1');
  return int(ms, Number.MAX_SAFE_INTEGER) && int(counter, Number.MAX_SAFE_INTEGER) ? { v, t: [ms, counter], w, ...(after === undefined ? {} : { after }), ...(typeof chosenAt === 'number' ? { chosenAt } : {}) } : null;
}

// Bound worst-case reads even when a client sends a hostile operation log.
const maxOperations = 4_000_000;
export function readRegisters(doc: Y.Doc, docId: string, maps: readonly ProductionMap[] = shotMaps) {
  const data = new Map<ProductionMap, Map<string, Fields>>();
  const reviewOrder = new Map<string, Winner>();
  const frameAssetOperations = new Map<string, string>();
  const frameAssetConflicts = new Map<string, string[]>();
  let invalid = 0, operations = 0, latest: Clock = [0, 0], blocked = false;
  for (const name of maps) {
    const result = new Map<string, Fields>();
    data.set(name, result);
    if (hasSequenceContent(doc.share.get(name))) { invalid++; blocked = true; continue; }
    let map: Y.Map<unknown>;
    try { map = doc.getMap(name); } catch { invalid++; blocked = true; continue; }
    operations += map.size;
    if (map.size > maxOperations) { invalid++; blocked = true; continue; }
    const winners = new Map<string, Map<string, Winner>>();
    const conditionalAssets = new Map<string, Winner[]>();
    for (const [entry, raw] of map) {
      const parts = parseKey(entry, 4);
      const value = parts && readFieldEnvelope(raw, name, parts[2]);
      if (!parts || !value) { invalid++; continue; }
      if (clockOrder(value.t, latest) > 0) latest = value.t;
      const [scope, id, field, operation] = parts;
      if (scope !== docId) continue;
      let fields = winners.get(id);
      if (!fields) winners.set(id, fields = new Map());
      const candidate = { ...value, operation };
      if (value.after) {
        let children = conditionalAssets.get(id);
        if (!children) conditionalAssets.set(id, children = []);
        children.push(candidate);
        continue;
      }
      const previous = fields.get(field);
      if (!previous || writeOrder(candidate, previous) > 0) fields.set(field, candidate);
    }
    for (const [id, fields] of winners) {
      let asset = name === 'frameFields' ? fields.get('assetId') : undefined;
      const uploads = conditionalAssets.get(id) ?? [];
      const children = new Map<string, Winner[]>();
      const operations = new Set(uploads.map(upload => upload.operation));
      for (const upload of uploads) {
        const parent = upload.after!;
        const siblings = children.get(parent) ?? [];
        if (!children.has(parent)) children.set(parent, siblings);
        siblings.push(upload);
      }
      const conflicts = new Set<string>();
      const heads: Winner[] = [];
      const candidates = asset ? [asset]
        : fields.get('exists')?.v === true ? [] : uploads.filter(upload => !operations.has(upload.after!));
      for (const parent of candidates) {
        // Clock order validates ancestry. Only branch heads compete by selection time.
        const descendants = (children.get(parent.operation) ?? []).filter(upload => writeOrder(upload, parent) > 0);
        if (descendants.length) {
          for (const child of descendants) candidates.push(child);
        } else heads.push(parent);
      }
      for (const head of heads) {
        if (head !== asset && typeof head.v === 'string') conflicts.add(head.v);
      }
      asset = heads.reduce<Winner | undefined>((winner, head) =>
        !winner || compareImageChoices(head, head.operation, winner, winner.operation) > 0 ? head : winner, undefined);
      if (asset) {
        fields.set('assetId', asset);
        frameAssetOperations.set(id, asset.operation);
        if (typeof asset.v === 'string') conflicts.delete(asset.v);
        if (conflicts.size) frameAssetConflicts.set(id, [...conflicts].sort(compare));
      }
      result.set(id, new Map([...fields].map(([field, write]) => [field, write.v])));
      const ready = name === 'productionReviews' ? fields.get('complete') : undefined;
      if (ready?.v === true) reviewOrder.set(id, ready);
    }
  }
  const compareReviews = (a: string, b: string) => {
    const left = reviewOrder.get(a), right = reviewOrder.get(b);
    return left && right ? writeOrder(left, right) : Number(!!left) - Number(!!right);
  };
  return { data, invalid, operations, latest, blocked, compareReviews, frameAssetOperations, frameAssetConflicts };
}

const sessionWriters = new WeakMap<Y.Doc, string>();
const localClocks = new WeakMap<Y.Doc, Clock>();
export function writeFields(doc: Y.Doc, docId: string, writes: readonly FieldWrite[], origin?: unknown, extra?: () => void, before?: () => void, attachmentAfter?: string, chosenAt?: number) {
  if (!isId(docId) || writes.some(([map, id, field, value]) => !isId(id) || !isId(field) || !validField(map, field, value))) {
    throw new Error('Invalid production field.');
  }
  const snapshot = readRegisters(doc, docId, productionMaps);
  if (snapshot.blocked) throw new Error('Production data needs repair before editing.');
  let writer = sessionWriters.get(doc);
  if (!writer) sessionWriters.set(doc, writer = crypto.randomUUID());
  const local = localClocks.get(doc);
  const latest = local && clockOrder(local, snapshot.latest) > 0 ? local : snapshot.latest;
  const now = Date.now();
  let t: Clock = now > latest[0] ? [now, 0] : [latest[0], latest[1] + 1];
  if (!Number.isSafeInteger(t[1])) t = [t[0] + 1, 0];
  if (!Number.isSafeInteger(t[0])) throw new Error('Production clock needs repair before editing.');
  const operation = crypto.randomUUID();
  localClocks.set(doc, t);
  doc.transact(() => {
    before?.();
    for (const [map, id, field, v] of writes) doc.getMap(map).set(key([docId, id, field, operation]), { v, t, w: writer, ...(attachmentAfter && map === 'frameFields' && field === 'assetId' ? { after: attachmentAfter, ...(chosenAt === undefined ? {} : { chosenAt }) } : {}) });
    extra?.();
  }, origin);
}

export const MAX_PRODUCTION_TEXT = productionLimits.storedNote;
export type ProductionText = 'shotNotes' | 'shotImageAlt' | 'frameCaption' | 'frameAlt';
export const productionTextKinds: readonly ProductionText[] = ['shotNotes', 'shotImageAlt', 'frameCaption', 'frameAlt'];
export const textRoot = (kind: ProductionText, docId: string, id: string) => kind + ':' + key([docId, id]);
export function isProductionTextPrefix(name: string, kinds: readonly ProductionText[] = productionTextKinds): boolean {
  const colon = name.indexOf(':');
  if (colon <= 0) return false;
  return (kinds as readonly string[]).includes(name.slice(0, colon));
}
export function parseProductionText(name: string): { kind: ProductionText; docId: string; id: string } | null {
  const colon = name.indexOf(':');
  if (colon <= 0) return null;
  const kind = name.slice(0, colon);
  if (!(productionTextKinds as readonly string[]).includes(kind)) return null;
  const parts = parseKey(name.slice(colon + 1), 2);
  if (!parts) return null;
  return { kind: kind as ProductionText, docId: parts[0], id: parts[1] };
}
export function isProductionText(name: string): boolean {
  return parseProductionText(name) !== null;
}
export function productionText(doc: Y.Doc, kind: ProductionText, docId: string, id: string): Y.Text | null {
  try { return doc.getText(textRoot(kind, docId, id)); } catch { return null; }
}
export function readText(doc: Y.Doc, kind: ProductionText, docId: string, id: string): { value: string; invalid: boolean; overLimit?: boolean } {
  const text = productionText(doc, kind, docId, id);
  if (!text) return { value: '', invalid: true };
  if (text.length > productionLimits.hardStoredNote) return { value: '', invalid: true, overLimit: true };
  const softLimit = kind === 'shotImageAlt' || kind === 'frameAlt' ? productionLimits.localAlt : productionLimits.localNote;
  const value = text.toString();
  return { value, invalid: value.length !== text.length, overLimit: text.length > softLimit };
}
