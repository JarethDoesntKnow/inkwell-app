import * as Y from 'yjs';

export const productionLimits = {
  id: 200, name: 120, heading: 500, shortText: 2000, localNote: 20_000, localAlt: 1_000,
  storedNote: 1_048_576, hardStoredNote: 8_388_608, entities: 20_000, operationsPerMap: 1_000_000,
} as const;

export const tupleKey = (parts: readonly string[]) => JSON.stringify(parts);
export const productionId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= productionLimits.id;
export const operationId = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
export const plainObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(v));
export const own = (v: object, k: string): unknown => Object.getOwnPropertyDescriptor(v, k)?.value;
export const boundedInteger = (v: unknown, low: number, high: number): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= low && v <= high;
export function decodeTuple(key: string, size: number): string[] | null {
  if (key.length > size * (productionLimits.id * 6 + 4) + 2) return null;
  try {
    const parts: unknown = JSON.parse(key);
    return Array.isArray(parts) && parts.length === size && parts.every(productionId) && tupleKey(parts) === key ? parts : null;
  } catch { return null; }
}

type Validator = (value: unknown) => boolean;
export type RegisterSchema = Record<string, Record<string, Validator>>;
export type Operation = { v: unknown; t: number; writer: string; supersedes?: string[]; conditional?: true; chosenAt?: number };
export type FieldVersion = Operation & { operationId: string; legacyGroup?: string };
export type RegisterIndex = Map<string, Map<string, FieldVersion[]>>;
export type RegisterWrite = readonly [map: string, id: string, field: string, value: unknown];
export type Replica = { writer: string; clock: number; persist?: (writer: string, clock: number) => void };

export function registerField(schema: RegisterSchema, map: string, field: string): Validator | undefined {
  const fields = Object.getOwnPropertyDescriptor(schema, map)?.value;
  return fields && Object.getOwnPropertyDescriptor(fields, field)?.value;
}

export function readOperation(schema: RegisterSchema, map: string, key: string, raw: unknown) {
  const parts = decodeTuple(key, 3);
  if (!parts || !operationId(parts[2]) || !plainObject(raw)) return null;
  const [id, field, opId] = parts;
  const v = own(raw, 'v'), t = own(raw, 't'), writer = own(raw, 'writer');
  const supersedes = own(raw, 'supersedes');
  const conditional = own(raw, 'conditional');
  const chosenAt = own(raw, 'chosenAt');
  if (Object.keys(raw).length !== 3 + Number(supersedes !== undefined) + Number(conditional !== undefined) + Number(chosenAt !== undefined) ||
      (chosenAt !== undefined && (conditional !== true || !boundedInteger(chosenAt, 0, Number.MAX_SAFE_INTEGER))) ||
      (conditional !== undefined && (conditional !== true || field !== 'assetId' || !Array.isArray(supersedes))) ||
      (supersedes !== undefined && (!Array.isArray(supersedes) ||
        supersedes.length > productionLimits.entities || !supersedes.every(operationId)))) return null;
  const validate = registerField(schema, map, field);
  return validate?.(v) && boundedInteger(t, 0, Number.MAX_SAFE_INTEGER) && productionId(writer)
    ? { id, field, version: { v, t, writer, operationId: opId, ...(supersedes === undefined ? {} : { supersedes }), ...(conditional === true ? { conditional: true as const } : {}), ...(typeof chosenAt === 'number' ? { chosenAt } : {}) } } : null;
}

const utf8 = new TextEncoder();
export function compareBytewise(a: string, b: string) {
  if (a === b) return 0;
  if (/^[\x00-\x7f]*$/.test(a) && /^[\x00-\x7f]*$/.test(b)) return a < b ? -1 : 1;
  const left = utf8.encode(a), right = utf8.encode(b);
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    if (left[i] !== right[i]) return left[i] - right[i];
  }
  return left.length - right.length || (a < b ? -1 : 1);
}

export function compareImageChoices(a: { chosenAt?: number }, aId: string, b: { chosenAt?: number }, bId: string) {
  return (a.chosenAt ?? 0) - (b.chosenAt ?? 0) || compareBytewise(aId, bId);
}

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.entries(value).sort(([a], [b]) => compareBytewise(a, b))
      .map(([key, item]) => JSON.stringify(key) + ':' + canonicalJson(item)).join(',') + '}';
  }
  return JSON.stringify(value);
}

function compareVersions(a: FieldVersion, b: FieldVersion) {
  return a.t - b.t || compareBytewise(a.writer, b.writer) || compareBytewise(a.operationId, b.operationId);
}

/** Updates encode root names and item shape, even before a receiver binds a root type. */
export function hasSequenceContent(root: Y.AbstractType<any> | undefined) {
  return !!root?._start;
}

export function readOperationMaps(doc: Y.Doc, schema: RegisterSchema) {
  const maps = new Map<string, RegisterIndex>();
  let latest = 0, invalid = 0, blocked = false;
  for (const name of Object.keys(schema)) {
    const index: RegisterIndex = new Map();
    maps.set(name, index);
    if (!doc.share.has(name)) continue;
    if (hasSequenceContent(doc.share.get(name))) { invalid++; blocked = true; continue; }
    let map: Y.Map<unknown>;
    try { map = doc.getMap(name); } catch { invalid++; blocked = true; continue; }
    if (map.size > productionLimits.operationsPerMap) { invalid++; blocked = true; continue; }
    for (const [key, raw] of map) {
      const item = readOperation(schema, name, key, raw);
      if (!item) { invalid++; continue; }
      const { id, field, version } = item;
      latest = Math.max(latest, version.t);
      let fields = index.get(id);
      if (!fields) index.set(id, fields = new Map());
      let versions = fields.get(field);
      if (!versions) fields.set(field, versions = []);
      versions.push(version);
    }
    if (index.size > productionLimits.entities) { index.clear(); invalid++; blocked = true; continue; }
    for (const fields of index.values()) {
      for (const versions of fields.values()) versions.sort((a, b) => compareVersions(b, a));
    }
  }
  return { maps, latest, invalid, blocked };
}

/** Legacy operations have no recorded causal context. Their winner is the baseline. */
export function registerHeads(versions: readonly FieldVersion[]) {
  const suppressed = new Set<string>();
  const baselines = new Set<string | undefined>();
  return versions.filter(version => {
    const legacy = version.supersedes === undefined;
    const head = !suppressed.has(version.operationId) && (!legacy || !baselines.has(version.legacyGroup));
    if (legacy) baselines.add(version.legacyGroup);
    for (const id of version.supersedes ?? []) suppressed.add(id);
    return head;
  });
}

export function registerHasConflict(versions: readonly FieldVersion[] = []) {
  const [first, ...rest] = registerHeads(versions);
  if (!first || !rest.length) return false;
  const value = canonicalJson(first.v);
  return rest.some(head => canonicalJson(head.v) !== value);
}

export function writeOperations(doc: Y.Doc, schema: RegisterSchema, replica: Replica, writes: readonly RegisterWrite[], origin?: unknown, trackCausality?: (map: string, field: string) => boolean,
  observedVersions?: (maps: ReadonlyMap<string, RegisterIndex>) =>
    (map: string, id: string, field: string) => readonly FieldVersion[] | undefined,
  conditional = false, chosenAt?: number) {
  if (!writes.length) return;
  if (!productionId(replica.writer) || !boundedInteger(replica.clock, 0, Number.MAX_SAFE_INTEGER)) throw new Error('Invalid production replica.');
  const current = readOperationMaps(doc, schema);
  if (current.blocked) throw new Error('Production data needs repair before editing.');
  const observe = observedVersions?.(current.maps);
  const counts = new Map<string, Set<string>>();
  const sizes = new Map<string, number>();
  for (const [map, id, field, v] of writes) {
    if (!productionId(id) || !registerField(schema, map, field)?.(v)) throw new Error('Invalid production field.');
    let ids = counts.get(map);
    if (!ids) counts.set(map, ids = new Set(current.maps.get(map)?.keys()));
    ids.add(id);
    const size = (sizes.get(map) ?? doc.getMap(map).size) + 1;
    if (ids.size > productionLimits.entities || size > productionLimits.operationsPerMap) throw new Error('Production storage limit reached.');
    sizes.set(map, size);
  }
  const t = 1 + Math.max(current.latest, replica.clock);
  if (!Number.isSafeInteger(t)) throw new Error('Production clock exhausted.');
  replica.persist?.(replica.writer, t);
  replica.clock = t;
  doc.transact(() => {
    for (const [map, id, field, v] of writes) {
      const versions = observe?.(map, id, field) ?? current.maps.get(map)?.get(id)?.get(field) ?? [];
      const operation: Operation = { v: structuredClone(v), t, writer: replica.writer };
      if (trackCausality?.(map, field)) operation.supersedes = registerHeads(versions).map(version => version.operationId);
      if (conditional) operation.conditional = true;
      if (conditional && chosenAt !== undefined) operation.chosenAt = chosenAt;
      doc.getMap(map).set(tupleKey([id, field, crypto.randomUUID()]), operation);
    }
  }, origin);
}

export function productionTextRoot(moduleId: string, entityId: string, field: string) {
  return 'pptext:' + tupleKey([moduleId, entityId, field]);
}

export function readProductionTextRoot(root: string) {
  return root.startsWith('pptext:') ? decodeTuple(root.slice(7), 3) : null;
}

export function plainProductionText(doc: Y.Doc, name: string): Y.Text | null {
  if (!doc.share.has(name)) return null;
  try {
    const text = doc.getText(name);
    if (text._map.size) return null;
    let count = 0;
    for (const part of text.toDelta() as { insert: unknown; attributes?: unknown }[]) {
      if (typeof part.insert !== 'string' || part.attributes !== undefined) return null;
      count += part.insert.length;
    }
    if (count !== text.length) return null;
    return text;
  } catch { return null; }
}

/** Identify text edits by item IDs, independent of how replicas split adjacent items. */
export function productionTextVersion(text: Y.Text | null) {
  const ranges: [client: number, clock: number, length: number, deleted: boolean][] = [];
  for (let item = text?._start; item; item = item.right) {
    const { client, clock } = item.id;
    const previous = ranges.at(-1);
    if (previous && previous[0] === client && previous[1] + previous[2] === clock && previous[3] === item.deleted) {
      previous[2] += item.length;
    } else ranges.push([client, clock, item.length, item.deleted]);
  }
  return ranges;
}

export function recoverProductionText(doc: Y.Doc, unreachable: (root: string) => boolean) {
  const recovery: { root: string; text: string }[] = [];
  for (const root of doc.share.keys()) {
    if (!unreachable(root)) continue;
    const value = plainProductionText(doc, root);
    if (value?.length) recovery.push({ root, text: value.toString() });
  }
  return recovery.sort((a, b) => compareBytewise(a.root, b.root));
}

function attachmentOperation(key: string) {
  return key.includes(',"assetId",') &&
    (decodeTuple(key, 3)?.[1] === 'assetId' || decodeTuple(key, 4)?.[2] === 'assetId');
}

/** Preserve the payload of deleted attachment operations so a peer can still redo them. */
export function collectProductionGarbage(item?: Y.Item) {
  return !item?.parentSub || !attachmentOperation(item.parentSub);
}

export function* retainedAttachmentIds(doc: Y.Doc, root: string) {
  const map = doc.share.get(root);
  if (!map) return;
  for (const [key, head] of map._map) {
    if (!attachmentOperation(key)) continue;
    for (let item: Y.Item | null = head; item; item = item.left) {
      const operation = item.content.getContent()[0];
      const id = plainObject(operation) ? own(operation, 'v') : undefined;
      if (typeof id === 'string' && operationId(id)) yield id;
    }
  }
}
