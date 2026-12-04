import * as Y from 'yjs';
import { projectScopeResolvers } from '../../extensions/sharedModules.js';

type RecordedScopes = { maps: Record<string, Record<string, string>>; texts: Record<string, string> };

function scopeLookup(doc: Y.Doc) {
  const resolvers = projectScopeResolvers(doc);
  return (root: string, key: string | null) => {
    const legacy = key === null ? projectRootDocId(root) : projectEntryDocId(root, key);
    if (legacy !== null) return legacy;
    for (const resolver of resolvers) {
      const scope = resolver(root, key);
      if (scope !== null) return scope;
    }
    return null;
  };
}


/** Decode breakdown's `%`-escaped id segment (`%7C` -> `|`, `%25` -> `%`). */
function decodeBreakdownId(raw: string): string {
  return raw.replace(/%7C|%25/gi, match => (match.toUpperCase() === '%7C' ? '|' : '%'));
}

function parseJsonStringArray(raw: string, length: number): string[] | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length !== length) return null;
    if (!parsed.every((part): part is string => typeof part === 'string')) return null;
    return parsed;
  } catch {
    return null;
  }
}

const REGISTER_MAPS = new Set([
  'shotFields',
  'shotRefFields',
  'shotImageFields',
  'productionReviews',
  'storyboardFields',
  'frameFields',
  'importedShotIds',
  'importedFrameIds',
]);

const TUPLE2_MAPS = new Set([
  'removedSceneOrigins',
  'importedSceneIds',
  'importedSceneData',
  'importedLineIds',
]);

const TEXT_PREFIXES = ['shotNotes:', 'shotImageAlt:', 'frameCaption:', 'frameAlt:'];

/**
 * Which script `docId` owns a top-level shared type in `project:<id>`,
 * or `null` when the root is project-wide (or scoped per map key instead).
 */
export function projectRootDocId(rootName: string): string | null {
  if (rootName.startsWith('bdnote:')) {
    const rest = rootName.slice('bdnote:'.length);
    const sep = rest.indexOf('|');
    if (sep <= 0) return null;
    return decodeBreakdownId(rest.slice(0, sep));
  }
  for (const prefix of TEXT_PREFIXES) {
    if (rootName.startsWith(prefix)) {
      const parts = parseJsonStringArray(rootName.slice(prefix.length), 2);
      return parts?.[0] ?? null;
    }
  }
  return null;
}

/**
 * Which script `docId` owns a specific `(rootName, key)` map entry in `project:<id>`,
 * or `null` when the entry is project-wide (elements, characters, locations, settings).
 */
export function projectEntryDocId(rootName: string, key: string): string | null {
  if (REGISTER_MAPS.has(rootName)) {
    return parseJsonStringArray(key, 4)?.[0] ?? null;
  }
  if (TUPLE2_MAPS.has(rootName)) {
    return parseJsonStringArray(key, 2)?.[0] ?? null;
  }
  if (rootName === 'breakdown') {
    const sep = key.indexOf('|');
    if (sep <= 0) return null;
    return decodeBreakdownId(key.slice(0, sep));
  }
  if (rootName === 'extensions') {
    return key || null;
  }
  return null;
}

export interface DirtyTargets {
  maps: Record<string, string[]>;
  texts: string[];
  overflow?: boolean;
}

export interface ReplaySegment {
  /** Base64-encoded Yjs v1 binary update captured from the stale offline doc. */
  update: string;
  /** Script docIds whose structs and deletions must be excluded when replaying this segment. */
  replacedDocs: string[];
  /** Surviving dirty targets in this segment (used for chained `dropped` detection). */
  dirty: DirtyTargets;
  scopes?: RecordedScopes;
}

export interface OfflineReplay {
  segments?: ReplaySegment[];
  /** Optional empty/legacy fields kept for backwards compatibility with callers passing `{ maps: [], texts: [] }`. */
  maps?: { root: string; key: string; has: boolean; value?: unknown }[];
  texts?: { root: string; text: string }[];
}

export function hasOfflineReplay(replay: OfflineReplay | null | undefined): boolean {
  if (!replay) return false;
  return (replay.segments?.length ?? 0) > 0 || (replay.maps?.length ?? 0) > 0 || (replay.texts?.length ?? 0) > 0;
}

function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function writeVarUint(out: number[], num: number) {
  while (num > 0x7f) {
    out.push(0x80 | (num & 0x7f));
    num = Math.floor(num / 128);
  }
  out.push(num & 0x7f);
}

function encodeDeleteSetUpdate(clientsMap: Map<number, { clock: number; len: number }[]>): Uint8Array {
  const entries = [...clientsMap.entries()].filter(([, list]) => list.length > 0);
  const out = [0]; // 0 struct clients
  writeVarUint(out, entries.length);
  for (const [client, list] of entries) {
    list.sort((a, b) => a.clock - b.clock);
    const merged: { clock: number; len: number }[] = [];
    for (const item of list) {
      const prev = merged[merged.length - 1];
      if (prev && item.clock <= prev.clock + prev.len) {
        prev.len = Math.max(prev.len, item.clock + item.len - prev.clock);
      } else {
        merged.push({ clock: item.clock, len: item.len });
      }
    }
    writeVarUint(out, client);
    writeVarUint(out, merged.length);
    for (const item of merged) {
      writeVarUint(out, item.clock);
      writeVarUint(out, item.len);
    }
  }
  return new Uint8Array(out);
}

function isRangeDeletedIn(ds: ReturnType<typeof Y.createDeleteSetFromStructStore>, client: number, start: number, end: number): boolean {
  const items = ds.clients.get(client);
  if (!items || items.length === 0) return false;
  let lo = 0;
  let hi = items.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const item = items[mid];
    if (start < item.clock) {
      hi = mid - 1;
    } else if (start >= item.clock + item.len) {
      lo = mid + 1;
    } else {
      return end <= item.clock + item.len;
    }
  }
  return false;
}

function partitionDirty(
  dirty: DirtyTargets,
  replaced: ReadonlySet<string>,
  scopeOf?: (root: string, key: string | null) => string | null,
): { surviving: DirtyTargets; dropped: boolean; hasSurviving: boolean } {
  const maps: Record<string, string[]> = {};
  const texts: string[] = [];
  let dropped = !!dirty.overflow;
  let hasSurviving = !!dirty.overflow;

  for (const [root, keys] of Object.entries(dirty.maps)) {
    const kept: string[] = [];
    for (const key of keys) {
      const scope = scopeOf?.(root, key) ?? projectEntryDocId(root, key);
      if (scope !== null && replaced.has(scope)) {
        dropped = true;
      } else {
        kept.push(key);
        hasSurviving = true;
      }
    }
    if (kept.length) maps[root] = kept;
  }

  for (const root of dirty.texts) {
    const scope = scopeOf?.(root, null) ?? projectRootDocId(root);
    if (scope !== null && replaced.has(scope)) {
      dropped = true;
    } else {
      texts.push(root);
      hasSurviving = true;
    }
  }

  return {
    surviving: { maps, texts, ...(dirty.overflow ? { overflow: true } : {}) },
    dropped,
    hasSurviving,
  };
}

/**
 * Partition dirty local edits in a stale `project:<id>` Y.Doc into a real Yjs
 * CRDT replay excluding `replacedDocs`, and report whether any local edit belonged
 * to one of the `replacedDocs` (`dropped`).
 */
export function extractOfflineReplay(
  ydoc: Y.Doc,
  dirty: DirtyTargets,
  replacedDocs: readonly string[],
  sinceStateVector?: Uint8Array,
): { replay: OfflineReplay; dropped: boolean } {
  const replaced = new Set(replacedDocs);
  const mapScopes: RecordedScopes['maps'] = Object.create(null);
  const textScopes: RecordedScopes['texts'] = Object.create(null);
  const lookup = scopeLookup(ydoc);
  const record = (root: string, key: string | null) => {
    const scope = lookup(root, key);
    if (scope !== null) {
      if (key === null) textScopes[root] = scope;
      else (mapScopes[root] ??= Object.create(null))[key] = scope;
    }
    return scope;
  };
  const { surviving, dropped, hasSurviving } = partitionDirty(dirty, replaced, record);
  if (!hasSurviving) {
    return { replay: { segments: [] }, dropped };
  }
  const update = sinceStateVector
    ? Y.encodeStateAsUpdate(ydoc, sinceStateVector)
    : Y.encodeStateAsUpdate(ydoc);
  return {
    replay: {
      segments: [{
        update: toBase64(update),
        replacedDocs: [...replaced],
        dirty: surviving,
        scopes: { maps: mapScopes, texts: textScopes },
      }],
    },
    dropped,
  };
}

/** Filter an already-extracted replay against an additional set of replaced scripts. */
export function filterOfflineReplay(
  replay: OfflineReplay,
  replacedDocs: readonly string[],
): { replay: OfflineReplay; dropped: boolean } {
  const replaced = new Set(replacedDocs);
  let dropped = false;
  const segments: ReplaySegment[] = [];
  for (const segment of replay.segments ?? []) {
    const part = partitionDirty(segment.dirty, replaced, (root, key) =>
      recordedScope(segment.scopes, root, key));
    if (part.dropped) dropped = true;
    if (part.hasSurviving) {
      segments.push({
        update: segment.update,
        replacedDocs: [...new Set([...segment.replacedDocs, ...replaced])],
        dirty: part.surviving,
      });
    }
  }
  return { replay: { segments }, dropped };
}

/** Combine an earlier pending replay with newer local edits (order preserved). */
export function mergeOfflineReplays(earlier: OfflineReplay, later: OfflineReplay): OfflineReplay {
  return {
    segments: [...(earlier.segments ?? []), ...(later.segments ?? [])],
  };
}

/**
 * Filter a Yjs binary update against `target` so that every struct and deletion
 * outside `replacedDocs` merges with exact Yjs CRDT semantics, while every struct
 * and deletion belonging to `replacedDocs` is stripped (replaced by contiguous Y.GC
 * tombstones for any client that also has kept structs).
 */
function filterYjsUpdateByScope(
  target: Y.Doc,
  update: Uint8Array,
  replacedDocs: ReadonlySet<string>,
  captured?: RecordedScopes,
): Uint8Array | null {
  const targetSV = Y.encodeStateVector(target);
  const diff = Y.diffUpdate(update, targetSV);
  const decoded = Y.decodeUpdate(diff);
  const targetState = Y.encodeStateAsUpdate(target);
  const targetDs = Y.createDeleteSetFromStructStore(target.store);

  const scratch = new Y.Doc({ gc: false });
  try {
    Y.applyUpdate(scratch, targetState);
    Y.applyUpdate(scratch, update);

    const lookup = scopeLookup(scratch);
    const roots = new Map<unknown, string>();
    for (const [name, root] of scratch.share) roots.set(root, name);
    const itemScope = (item: Y.Item): string | null => {
      let cur: unknown = item.parent;
      let mapKey: string | null = item.parentSub;
      while (cur instanceof Y.AbstractType) {
        const rootName = roots.get(cur);
        if (rootName !== undefined) {
          return recordedScope(captured, rootName, mapKey) ?? lookup(rootName, mapKey);
        }
        const parentItem = cur._item;
        if (!parentItem) return null;
        mapKey = parentItem.parentSub;
        cur = parentItem.parent;
      }
      return null;
    };

    const byClient = new Map<number, Y.AbstractStruct[]>();
    const clientsWithKeptItems = new Set<number>();
    for (const s of decoded.structs) {
      let out: Y.AbstractStruct = s;
      if (s instanceof Y.Item) {
        const integrated = Y.getItem(scratch.store, s.id);
        const scope = integrated instanceof Y.Item ? itemScope(integrated) : null;
        if (scope !== null && replacedDocs.has(scope)) {
          out = new Y.GC(s.id, s.length);
        } else {
          clientsWithKeptItems.add(s.id.client);
        }
      }
      let list = byClient.get(s.id.client);
      if (!list) byClient.set(s.id.client, list = []);
      list.push(out);
    }

    const keptDs = new Map<number, { clock: number; len: number }[]>();
    let hasKeptDelete = false;
    for (const [client, items] of decoded.ds.clients) {
      const clientStructs = scratch.store.clients.get(client);
      if (!clientStructs) continue;
      for (const d of items) {
        const dEnd = d.clock + d.len;
        let lo = 0;
        let hi = clientStructs.length - 1;
        let idx = clientStructs.length;
        while (lo <= hi) {
          const mid = (lo + hi) >>> 1;
          if (clientStructs[mid].id.clock + clientStructs[mid].length > d.clock) {
            idx = mid;
            hi = mid - 1;
          } else {
            lo = mid + 1;
          }
        }
        for (; idx < clientStructs.length; idx++) {
          const s = clientStructs[idx];
          if (s.id.clock >= dEnd) break;
          if (!(s instanceof Y.Item)) continue;
          const scope = itemScope(s);
          if (scope !== null && replacedDocs.has(scope)) continue;
          const start = Math.max(d.clock, s.id.clock);
          const end = Math.min(dEnd, s.id.clock + s.length);
          if (end <= start) continue;
          if (isRangeDeletedIn(targetDs, client, start, end)) continue;
          let list = keptDs.get(client);
          if (!list) keptDs.set(client, list = []);
          list.push({ clock: start, len: end - start });
          hasKeptDelete = true;
        }
      }
    }

    const hasKeptStruct = clientsWithKeptItems.size > 0;
    if (!hasKeptStruct && !hasKeptDelete) return null;

    const parts: Uint8Array[] = [];
    if (hasKeptStruct) {
      const tmp = new Y.Doc({ gc: false });
      try {
        for (const client of clientsWithKeptItems) {
          const list = byClient.get(client)!;
          list.sort((a, b) => a.id.clock - b.id.clock);
          const filled: Y.AbstractStruct[] = [];
          let expected = list[0].id.clock;
          for (const s of list) {
            if (s.id.clock > expected) {
              filled.push(new Y.Skip(Y.createID(client, expected), s.id.clock - expected));
            }
            filled.push(s);
            expected = Math.max(expected, s.id.clock + s.length);
          }
          tmp.store.clients.set(client, filled as (Y.GC | Y.Item)[]);
        }
        parts.push(Y.encodeStateAsUpdate(tmp));
      } finally {
        tmp.destroy();
      }
    }
    if (hasKeptDelete) {
      parts.push(encodeDeleteSetUpdate(keptDs));
    }
    return parts.length === 1 ? parts[0] : Y.mergeUpdates(parts);
  } finally {
    scratch.destroy();
  }
}

/**
 * Apply salvaged offline edits onto a freshly synced `project:<id>` document
 * using true Yjs CRDT merge outside `replacedDocs`. Returns `true` if any update
 * was applied. Idempotent if called more than once with the same replay.
 */
export function applyOfflineReplay(ydoc: Y.Doc, replay: OfflineReplay, origin?: unknown): boolean {
  let applied = false;
  for (const segment of replay.segments ?? []) {
    let raw: Uint8Array;
    try {
      raw = fromBase64(segment.update);
    } catch {
      continue;
    }
    const filtered = filterYjsUpdateByScope(ydoc, raw, new Set(segment.replacedDocs), segment.scopes);
    if (filtered) {
      Y.applyUpdate(ydoc, filtered, origin);
      applied = true;
    }
  }
  return applied;
}

function recordedScope(scopes: RecordedScopes | undefined, root: string, key: string | null) {
  if (!scopes || !Object.hasOwn(key === null ? scopes.texts : scopes.maps, root)) return null;
  if (key === null) return scopes.texts[root];
  const keys = scopes.maps[root];
  return Object.hasOwn(keys, key) ? keys[key] : null;
}
