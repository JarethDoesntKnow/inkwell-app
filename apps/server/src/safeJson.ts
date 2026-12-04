import * as Y from 'yjs';

/**
 * Safe reading and writing of what collaborators store. Anyone with write
 * access to a document can store any Yjs value: bigint, binary, nested types,
 * subdocuments, very deep nesting, objects whose prototype was set through a
 * `__proto__` key. Every server reader and JSON writer goes through here.
 */
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export const MAX_JSON_DEPTH = 64;

/** Keys that change an object's prototype or shadow its methods when copied naively. */
export const UNSAFE_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

const plainProto = (v: object) => {
  const p = Object.getPrototypeOf(v);
  return p === Object.prototype || p === null;
};

/**
 * A JSON copy of any stored value: bigint becomes text, binary becomes base64,
 * subdocuments and functions are dropped, shared types are read through their
 * own keys, nesting and cycles are bounded, inherited keys are ignored.
 * With `strip`, bigint and binary are dropped instead of converted.
 */
export function toSafeJson(value: unknown, strip = false): Json | undefined {
  const seen = new Set<object>();
  const walk = (v: unknown, depth: number): Json | undefined => {
    if (v === null) return null;
    switch (typeof v) {
      case 'string':
      case 'boolean':
        return v;
      case 'number':
        return Number.isFinite(v) ? v : null;
      case 'bigint':
        return strip ? undefined : v.toString();
      case 'object':
        break;
      default:
        return undefined;
    }
    const o = v as object;
    if (depth >= MAX_JSON_DEPTH || seen.has(o) || o instanceof Y.Doc) return undefined;
    if (o instanceof Uint8Array) return strip ? undefined : btoa(Array.from(o, byte => String.fromCharCode(byte)).join(''));
    seen.add(o);
    try {
      if (o instanceof Y.Map) {
        const out: Record<string, Json> = {};
        for (const [k, x] of o.entries()) {
          if (UNSAFE_KEYS.has(k)) continue;
          const j = walk(x, depth + 1);
          if (j !== undefined) out[k] = j;
        }
        return out;
      }
      if (o instanceof Y.Array) return o.toArray().map((x) => walk(x, depth + 1) ?? null);
      if (o instanceof Y.AbstractType) return o.toString();
      if (Array.isArray(o)) return o.map((x) => walk(x, depth + 1) ?? null);
      const out: Record<string, Json> = {};
      for (const k of Object.keys(o)) {
        if (UNSAFE_KEYS.has(k)) continue;
        const j = walk((o as Record<string, unknown>)[k], depth + 1);
        if (j !== undefined) out[k] = j;
      }
      return out;
    } catch {
      return undefined;
    } finally {
      seen.delete(o);
    }
  };
  return walk(value, 0);
}

/** JSON text for any stored value; never throws. */
export function jsonText(value: unknown, space?: number): string {
  return JSON.stringify(toSafeJson(value) ?? null, null, space);
}

/**
 * Whether a stored value is already plain data that every reader and JSON
 * writer handles: no bigint, binary, shared types or subdocuments, no
 * replaced prototypes, bounded depth. Undefined and non-finite numbers are
 * allowed (JSON drops or nulls them), so legitimate values are never rewritten.
 */
export function isPlainData(v: unknown, depth = 0): boolean {
  if (v === null || v === undefined) return true;
  switch (typeof v) {
    case 'string':
    case 'boolean':
    case 'number':
      return true;
    case 'object':
      break;
    default:
      return false;
  }
  if (depth >= MAX_JSON_DEPTH) return false;
  if (Array.isArray(v)) return Object.getPrototypeOf(v) === Array.prototype && v.every((x) => isPlainData(x, depth + 1));
  if (!plainProto(v as object)) return false;
  for (const k of Object.keys(v as object)) if (UNSAFE_KEYS.has(k) || !isPlainData((v as Record<string, unknown>)[k], depth + 1)) return false;
  return true;
}

/** A plain object (not an array, not a shared type, prototype not replaced). */
export function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v) && plainProto(v);
}

/** A map's entries as JSON, read by its own keys. */
export function readMapJson(map: Y.Map<unknown>): Record<string, Json> {
  const out: Record<string, Json> = {};
  for (const [k, v] of map.entries()) {
    if (UNSAFE_KEYS.has(k)) continue;
    const j = toSafeJson(v);
    if (j !== undefined) out[k] = j;
  }
  return out;
}

// --- comments, chat and mind maps -------------------------------------------

export interface SafeMessage {
  id: string;
  author: string;
  authorName?: string;
  text: string;
  ts: number;
  mentions: string[];
}
export interface SafeThread {
  id: string;
  lineId?: string;
  quote?: string;
  resolved: boolean;
  messages: SafeMessage[];
}

const str = (v: unknown) => (typeof v === 'string' ? v : undefined);

/** A chat or comment message, or null when it is not one. */
export function readMessage(v: unknown): SafeMessage | null {
  if (!isRecord(v) || typeof v.text !== 'string') return null;
  return {
    id: str(v.id) ?? '',
    author: str(v.author) ?? '',
    ...(str(v.authorName) !== undefined ? { authorName: v.authorName as string } : {}),
    text: v.text,
    ts: typeof v.ts === 'number' && Number.isFinite(v.ts) ? v.ts : 0,
    mentions: Array.isArray(v.mentions) ? v.mentions.filter((m): m is string => typeof m === 'string') : [],
  };
}

/** A comment thread, or null when it is not one. */
export function readThread(key: string, value: unknown): SafeThread | null {
  // Threads are Y.Maps with a Y.Array of messages; older ones are plain JSON.
  const v = value instanceof Y.Map ? toSafeJson(value, true) : value;
  if (!isRecord(v) || !Array.isArray(v.messages)) return null;
  return {
    id: str(v.id) ?? key,
    ...(str(v.lineId) !== undefined ? { lineId: v.lineId as string } : {}),
    ...(str(v.quote) !== undefined ? { quote: v.quote as string } : {}),
    resolved: v.resolved === true,
    messages: v.messages.flatMap((m) => readMessage(m) ?? []),
  };
}

export function readThreads(doc: Y.Doc): SafeThread[] {
  const out: SafeThread[] = [];
  for (const [k, v] of doc.getMap<unknown>('threads').entries()) {
    const t = readThread(k, v);
    if (t) out.push(t);
  }
  return out;
}

export function readChat(doc: Y.Doc): SafeMessage[] {
  return doc.getArray<unknown>('messages').toArray().flatMap((m) => readMessage(m) ?? []);
}

/** A mind map's data as JSON. */
export function readMind(doc: Y.Doc): Record<string, Json> {
  return readMapJson(doc.getMap<unknown>('mind'));
}
