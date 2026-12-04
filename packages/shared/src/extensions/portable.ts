import type { PortableValues } from '../kernel/document/carried.js';
import type * as Y from 'yjs';
import type { ScriptDoc, TagDef } from '../model.js';
import type { Contribution } from './contracts.js';
import type { Registry } from './registry.js';

export interface PortableContext {
  project: Y.Doc;
  docId: string;
  script: ScriptDoc;
  inPlace?: boolean;
  remapped?: Map<string, string>;
  presentCodecs?: ReadonlySet<string>;
}
export interface PortableCodec extends Contribution {
  version: number;
  metaKey: string;
  xmlKey: string;
  collect(ctx: PortableContext, replace: boolean): unknown;
  parse(raw: unknown): unknown;
  restore(ctx: PortableContext, value: unknown, mode: 'merge' | 'replace'): void;
  validate?(value: unknown, present: ReadonlySet<string>): void;
  prepare?(ctx: PortableContext): ScriptDoc;
  applies?(script: ScriptDoc): boolean;
  assets?(value: unknown): { store: string; ids: readonly string[] };
  remapAssets?(value: unknown, remap: (id: string) => string): unknown;
}
export interface MetadataPolicy extends Contribution { carried: readonly string[]; retainedPrefixes: readonly string[] }
export interface TagResolver extends Contribution { resolve(tag: TagDef, entries: readonly [string, unknown][]): TagDef }
export function collectPortable(
  codecs: Registry<PortableCodec>,
  ctx: PortableContext,
  replace = false,
  onError?: (codec: PortableCodec, error: unknown) => void,
): ScriptDoc {
  let script = ctx.script;
  const modules: PortableValues = { ...ctx.project.getMap<PortableValues>('extensions').get(ctx.docId) };
  for (const codec of codecs.list()) {
    try {
      script = codec.prepare?.({ ...ctx, script }) ?? script;
      // Always export an explicit block for every registered contributor (even when empty)
      // so in-place restore clears records added since the export, while legacy files that
      // omit a contributor's block still leave that module untouched.
      const value = codec.collect({ ...ctx, script }, true);
      if (value != null) {
        if (!replace) modules[codec.id] = { version: codec.version, value };
        script = { ...script, meta: { ...script.meta, [codec.metaKey]: value } };
      }
    } catch (error) {
      if (onError) onError(codec, error);
      else throw error;
    }
  }
  return Object.keys(modules).length ? { ...script, meta: { ...script.meta, extensions: { version: 1, modules } } } : script;
}
export function extractPortable(codecs: Registry<PortableCodec>, script: ScriptDoc): PortableValues {
  const values: PortableValues = Object.create(null);
  const raw = script.meta.extensions;
  if (raw !== undefined) {
    if (raw?.version !== 1 || !raw.modules || Array.isArray(raw.modules) ||
        typeof raw.modules !== 'object' || !boundedJson(raw)) {
      throw new Error('Invalid portable contributor envelope.');
    }
    for (const [id, entry] of Object.entries(raw.modules)) {
      if (!entry || !Number.isSafeInteger(entry.version) || entry.version < 1 || !Object.hasOwn(entry, 'value')) {
        throw new Error(`Invalid portable contributor: ${id}.`);
      }
      const codec = codecs.get(id);
      if (codec && entry.version !== codec.version) {
        throw new Error(`Unsupported portable contributor version: ${id}.`);
      }
      values[id] = entry;
    }
  }
  delete script.meta.extensions;
  const present = new Set<string>();
  for (const codec of codecs.list()) {
    const entry = values[codec.id];
    const legacy = script.meta[codec.metaKey];
    delete script.meta[codec.metaKey];
    if (entry?.version === codec.version) {
      values[codec.id] = { version: codec.version, value: codec.parse(entry.value) };
      present.add(codec.id);
    } else if (legacy !== undefined) {
      values[codec.id] = { version: codec.version, value: codec.parse(legacy) };
      present.add(codec.id);
    }
  }
  for (const codec of codecs.list()) {
    const entry = values[codec.id];
    if (entry?.version === codec.version) codec.validate?.(entry.value, present);
  }
  return values;
}
export function restorePortable(codecs: Registry<PortableCodec>, ctx: PortableContext, values: PortableValues, mode: 'merge' | 'replace' = 'merge'): void {
  const unknown: PortableValues = {};
  const present = new Set<string>();
  for (const [id, entry] of Object.entries(values)) {
    if (codecs.get(id)?.version !== entry.version) unknown[id] = entry;
    else present.add(id);
  }
  for (const codec of codecs.list()) {
    const entry = values[codec.id];
    if (entry?.version === codec.version) codec.validate?.(entry.value, present);
  }
  if (Object.keys(unknown).length) ctx.project.getMap('extensions').set(ctx.docId, unknown);
  const sharedCtx: PortableContext = {
    ...ctx,
    remapped: ctx.remapped ?? new Map(),
    presentCodecs: ctx.presentCodecs ?? present,
  };
  for (const codec of codecs.list()) {
    const entry = values[codec.id];
    if (entry?.version === codec.version || (!entry && mode === 'merge' && codec.applies?.(sharedCtx.script))) {
      codec.restore(sharedCtx, entry?.value ?? null, mode);
    }
  }
}

function boundedJson(value: unknown): boolean {
  let count = 0;
  const visit = (v: unknown, depth: number): boolean => {
    if (++count > 100_000 || depth > 40) return false;
    if (v === null || typeof v === 'boolean') return true;
    if (typeof v === 'string') return v.length <= 1_000_000;
    if (typeof v === 'number') return Number.isFinite(v);
    if (Array.isArray(v)) return v.every(x => visit(x, depth + 1));
    if (typeof v !== 'object' || !v || Object.getPrototypeOf(v) !== Object.prototype) return false;
    return Object.entries(v).every(([key, item]) => key !== '__proto__' && key !== 'constructor' && visit(item, depth + 1));
  };
  return visit(value, 0) && JSON.stringify(value).length <= 4_000_000;
}

export function portableAssets(codecs: Registry<PortableCodec>, values: PortableValues) {
  const stores = new Map<string, Set<string>>();
  for (const codec of codecs.list()) {
    const value = values[codec.id];
    if (!value || value.version !== codec.version || !codec.assets) continue;
    const { store, ids } = codec.assets(value.value);
    if (!ids.length) continue;
    let group = stores.get(store);
    if (!group) stores.set(store, group = new Set());
    ids.forEach(id => group.add(id));
  }
  return stores;
}

export function remapPortableAssets(codecs: Registry<PortableCodec>, values: PortableValues, stores: ReadonlyMap<string, ReadonlyMap<string, string>>) {
  const result = { ...values };
  for (const codec of codecs.list()) {
    const value = values[codec.id];
    if (!value || value.version !== codec.version || !codec.assets || !codec.remapAssets) continue;
    const { store, ids } = codec.assets(value.value);
    if (!ids.length) continue;
    const remap = stores.get(store);
    result[codec.id] = { ...value, value: codec.remapAssets(value.value, id => {
      const asset = remap?.get(id);
      if (!asset) throw new Error('A referenced file is missing from this export.');
      return asset;
    }) };
  }
  return result;
}
