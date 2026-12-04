import * as Y from 'yjs';
import { documentValidators, type DocKind, type DocumentValidator } from './kernel/sync/validation.js';
export type { DocKind } from './kernel/sync/validation.js';
import { UNSAFE_KEYS, isPlainData, isRecord, toSafeJson } from './safeJson.js';

/**
 * One validator per collaborative document type, run on load and after every
 * update. Each keeps its document loadable for everyone and its readers and
 * exports working, whatever a writer sent. Validators are total: an internal
 * error is logged and the document stays as it is. Legitimate content is
 * never rewritten: only values no client writes are removed or replaced.
 * Script structure (the editor's XML tree) is guarded by lineLocks.ts.
 */


export const validatorOrigin = Symbol('document-validator');
const MAX_PLAIN_TEXT = 1_048_576;

/** The validator for a document name; `docKind` is the documents table kind for `doc:` names. */
export function docKindOf(name: string, docKind?: string): DocKind | null {
  const prefix = name.slice(0, name.indexOf(':'));
  if (prefix === 'doc') return docKind === 'notes' || docKind === 'mindmap' ? docKind : 'script';
  if (prefix === 'comments' || prefix === 'chat' || prefix === 'project') return prefix;
  return null;
}

/** Top-level types holding text or XML rather than map entries. */
const textual: Record<DocKind, (name: string) => boolean> = {
  script: (n) => n === 'prosemirror',
  notes: (n) => n === 'md',
  mindmap: () => false,
  comments: () => false,
  chat: (n) => n === 'messages',
  project: () => false,
};

/** The top-level maps of a document (a type never read as a map is left alone). */
function maps(doc: Y.Doc, kind: DocKind, validators: readonly DocumentValidator[], only?: Set<string>): Y.Map<unknown>[] {
  const out: Y.Map<unknown>[] = [];
  for (const [name, type] of [...doc.share]) {
    if ((only && !only.has(name)) || textual[kind](name) || validators.some(v => v.isTextRoot?.(name))) continue;
    const base = type as Y.AbstractType<unknown>;
    if (type instanceof Y.Map) out.push(type as Y.Map<unknown>);
    // a type no reader has asked for yet: a map if it holds only keyed entries
    else if (base.constructor === Y.AbstractType && base._start === null && base._map.size) out.push(doc.getMap(name));
  }
  return out;
}

/** Remove what no client stores in a map: `__proto__` keys, nested types, subdocuments, bigint, binary, unbounded nesting. */
function cleanMap(map: Y.Map<unknown>, nestedMaps = false) {
  for (const key of [...map.keys()]) {
    const v = map.get(key);
    if (nestedMaps && v instanceof Y.Map && !UNSAFE_KEYS.has(key)) continue;
    if (UNSAFE_KEYS.has(key) || v instanceof Y.AbstractType || v instanceof Y.Doc) map.delete(key);
    else if (!isPlainData(v)) {
      const safe = toSafeJson(v, true);
      if (safe === undefined) map.delete(key);
      else map.set(key, safe);
    }
  }
}

/** Clean a plain-text Y.Text root: strip non-string embeds and cap total length. */
function cleanPlainText(doc: Y.Doc, name: string, maxLength: number) {
  let text: Y.Text;
  try { text = doc.getText(name); } catch { return; }
  let offset = 0;
  for (const run of text.toDelta() as { insert: unknown }[]) {
    if (typeof run.insert === 'string') offset += run.insert.length;
    else text.delete(offset, 1);
  }
  if (text.length > maxLength) {
    text.delete(maxLength, text.length - maxLength);
  }
}

/** Replace a map entry only when the repaired value differs. */
function repair(map: Y.Map<unknown>, key: string, next: unknown | undefined) {
  if (next === undefined) map.delete(key);
  else if (next !== map.get(key)) map.set(key, next);
}

const finite = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
/** Every field a comments or chat panel renders, typed: a wrong type becomes empty, legitimate text stays. */
function cleanDisplay(value: Record<string, unknown>, thread = false) {
  const next = { ...value };
  const strings = thread ? ['id', 'author', 'start', 'end', 'lineId', 'quote'] : ['id', 'author', 'authorName', 'text'];
  for (const key of strings) if (next[key] !== undefined && typeof next[key] !== 'string') next[key] = '';
  for (const key of thread ? ['createdAt'] : ['ts']) if (next[key] !== undefined && !finite(next[key])) next[key] = 0;
  if (thread && next.resolved !== undefined && typeof next.resolved !== 'boolean') next.resolved = false;
  if (!thread && next.mentions !== undefined) next.mentions = Array.isArray(next.mentions) ? next.mentions.filter(x => typeof x === 'string') : [];
  return next;
}
function cleanMessage(m: unknown) {
  return isRecord(m) && typeof m.text === 'string' ? cleanDisplay(m) : null;
}
/** A thread is a Y.Map of display fields plus `messages`, a Y.Array of plain messages (older threads are plain JSON). */
function validateComments(doc: Y.Doc) {
  const threads = doc.getMap<unknown>('threads');
  for (const [key, t] of [...threads.entries()]) {
    if (t instanceof Y.Map) { if (!validateThread(t)) threads.delete(key); continue; }
    if (!isRecord(t) || !Array.isArray(t.messages)) { threads.delete(key); continue; }
    const next = { ...cleanDisplay(t, true), messages: t.messages.map(cleanMessage).filter(Boolean) };
    if (JSON.stringify(next) !== JSON.stringify(t)) threads.set(key, next);
  }
}
function validateThread(t: Y.Map<unknown>): boolean {
  const messages = t.get('messages');
  if (!(messages instanceof Y.Array)) return false;
  for (const key of [...t.keys()]) {
    const v = t.get(key);
    if (key === 'messages') continue;
    if (UNSAFE_KEYS.has(key) || v instanceof Y.AbstractType || v instanceof Y.Doc) t.delete(key);
    else if (!isPlainData(v)) {
      const safe = toSafeJson(v, true);
      if (safe === undefined) t.delete(key); else t.set(key, safe);
    }
  }
  const fields = threadFields(t);
  for (const [key, v] of Object.entries(cleanDisplay(fields, true))) if (v !== fields[key]) t.set(key, v);
  validateMessages(messages);
  return true;
}
/** A thread's fields other than its messages, as JSON. */
function threadFields(t: Y.Map<unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, v] of t.entries()) if (key !== 'messages') out[key] = v;
  return out;
}
function validateMessages(messages: Y.Array<unknown>) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages.get(i), next = cleanMessage(toSafeJson(m, true));
    if (isPlainData(m) && JSON.stringify(m) === JSON.stringify(next)) continue;
    messages.delete(i, 1);
    if (next) messages.insert(i, [next]);
  }
}
function validateChat(doc: Y.Doc) {
  validateMessages(doc.getArray<unknown>('messages'));
}

function validateMind(doc: Y.Doc) {
  const mind = doc.getMap<unknown>('mind');
  if (mind.has('nodes')) {
    const nodes = mind.get('nodes');
    if (!isRecord(nodes)) mind.delete('nodes');
    else {
      const valid = (k: string, n: unknown) => isRecord(n) && n.id === k && typeof n.text === 'string' && finite(n.x) && finite(n.y) && (n.color === undefined || typeof n.color === 'string');
      if (!Object.entries(nodes).every(([k, n]) => valid(k, n))) {
        const next: Record<string, unknown> = {};
        for (const [k, n] of Object.entries(nodes)) {
          if (!isRecord(n)) continue;
          next[k] = { ...n, id: k, text: typeof n.text === 'string' ? n.text : '', x: finite(n.x) ? n.x : 0, y: finite(n.y) ? n.y : 0, color: typeof n.color === 'string' ? n.color : '' };
        }
        repair(mind, 'nodes', next);
      }
    }
  }
  if (mind.has('edges')) {
    const edges = mind.get('edges');
    if (!isRecord(edges)) mind.delete('edges');
    else if (!Object.values(edges).every((e) => isRecord(e) && typeof e.from === 'string' && typeof e.to === 'string'))
      repair(mind, 'edges', Object.fromEntries(Object.entries(edges).filter(([, e]) => isRecord(e) && typeof e.from === 'string' && typeof e.to === 'string')));
  }
}

function validateNotes(doc: Y.Doc) {
  // notes are plain text: embedded objects or types have no place in them
  const md = doc.getText('md');
  let offset = 0;
  for (const run of md.toDelta() as { insert: unknown }[]) {
    if (typeof run.insert === 'string') offset += run.insert.length;
    else md.delete(offset, 1);
  }
}

/** Each type's own shared types (typed first, so none is mistaken for a map) and its checks. */
const specific: Record<DocKind, { types(doc: Y.Doc): void; names: string[]; check?(doc: Y.Doc): void }> = {
  script: { types: (doc) => void doc.getXmlFragment('prosemirror'), names: [] },
  notes: { types: (doc) => void doc.getText('md'), names: ['md'], check: validateNotes },
  mindmap: { types: (doc) => void doc.getMap('mind'), names: ['mind'], check: validateMind },
  comments: { types: (doc) => void doc.getMap('threads'), names: ['threads'], check: validateComments },
  chat: { types: (doc) => void doc.getArray('messages'), names: ['messages'], check: validateChat },
  project: { types: () => undefined, names: [] },
};

/**
 * Validate a document of the given type. With `only`, just those top-level
 * names changed since the last run. Never throws.
 */
export function validateDocument(doc: Y.Doc, kind: DocKind, only?: Set<string>, registry = documentValidators()) {
  try {
    doc.transact(() => {
      const validators = (registry?.list() ?? []).filter(v => v.kind === kind);
      const own = specific[kind];
      own.types(doc);
      for (const map of maps(doc, kind, validators, only)) cleanMap(map, kind === 'comments' && map === doc.getMap('threads'));
      for (const [name, type] of [...doc.share]) {
        if (only && !only.has(name)) continue;
        const validator = validators.find(v => v.isTextRoot?.(name));
        if (validator || (kind === 'project' && type instanceof Y.Text)) {
          cleanPlainText(doc, name, validator?.maxTextLength ?? MAX_PLAIN_TEXT);
        }
      }
      if (own.check && (!only || own.names.some((n) => only.has(n)))) own.check(doc);
      for (const validator of validators) validator.repair?.(doc, only);
    }, validatorOrigin);
  } catch (error) {
    console.error('document validation failed', kind, error);
  }
}

type User = { id: string; name: string };
type AuthorOptions = {
  owners?: Map<number, User>;
  mayModerate?: (user: User) => boolean;
};
type SavedEntry = { item: Y.Item; value: Record<string, unknown>; index: number };
/** A comment thread as last validated: its map, its fields, and its messages by Yjs item. */
type SavedThread = { map: Y.Map<unknown>; fields: Record<string, unknown>; messages: Map<string, SavedEntry> };

const itemKey = (item: Y.Item, offset = 0) => `${item.id.client}:${item.id.clock + offset}`;
function itemAt(arr: Y.Array<unknown>, index: number): Y.Item {
  let position = 0;
  for (let item = arr._start; item; item = item.right) {
    if (item.deleted) continue;
    if (index < position + item.length) return item;
    position += item.length;
  }
  throw new Error('Missing array item');
}
/** Each message of an array by its Yjs item. */
function savedItems(arr: Y.Array<unknown>): Map<string, SavedEntry> {
  const out = new Map<string, SavedEntry>();
  let index = 0;
  for (let item = arr._start; item; item = item.right) {
    if (item.deleted) continue;
    for (let offset = 0; offset < item.length; offset++, index++) {
      const value = arr.get(index);
      if (isRecord(value)) out.set(itemKey(item, offset), { item, value, index });
    }
  }
  return out;
}
const savedValues = (t: SavedThread) => [...t.messages.values()].sort((a, b) => a.index - b.index).map(e => e.value);
const withoutToken = ({ authorshipItem: _, ...rest }: Record<string, unknown>) => rest;

/** Validates a live document after every change, looking only at the top-level types that changed. */
export class DocValidator {
  private changed = new Set<string>();
  /** Chat messages by Yjs item; retained entries follow their items, removed entries are forgotten. */
  private entries = new Map<string, SavedEntry>();
  private threads = new Map<string, SavedThread>();
  /** The messages of every thread version validated, by its item: what a later write over it observed. */
  private versions = new Map<string, Record<string, unknown>[]>();
  /** Thread writes that lost a concurrent conflict for their key, read before Yjs collects them. */
  private losers: Lost[] = [];
  /** Each thread's fields when last validated, kept after it is deleted. */
  private lastFields = new Map<string, Record<string, unknown>>();
  private owners: Map<number, User>;
  constructor(
    private doc: Y.Doc,
    readonly kind: DocKind,
    private options: AuthorOptions = {},
  ) {
    this.owners = options.owners || new Map();
    validateDocument(doc, kind);
    try {
      // Older JSON comment threads become per-message threads here, keeping their stored authors.
      doc.transact(() => this.bindAuthors(), validatorOrigin);
    } catch (error) { console.error('document validation failed', kind, error); }
    const threads = kind === 'comments' ? doc.getMap('threads') : null;
    if (threads) {
      // While the document is live, removed threads keep their content, so a reply an offline copy sent to a
      // thread someone removed still arrives and can be merged back (next load collects them as usual).
      const collect = doc.gcFilter;
      doc.gcFilter = (item) => !withinThreads(item, threads) && collect(item);
    }
    doc.on('afterTransaction', (tr: Y.Transaction) => {
      if (tr.origin === validatorOrigin) return;
      if (threads) this.losers.push(...lostWrites(tr, threads));
      for (const type of tr.changed.keys()) {
        let top = type as Y.AbstractType<unknown>;
        while (top._item?.parent instanceof Y.AbstractType) top = top._item.parent as Y.AbstractType<unknown>;
        for (const [name, t] of doc.share) if (t === top) this.changed.add(name);
      }
    });
  }
  /** Validate what changed. `user` is the connection that made the change: new messages are theirs. */
  run(user?: User) {
    if (!this.changed.size && !this.losers.length) return;
    const only = this.changed;
    this.changed = new Set();
    validateDocument(this.doc, this.kind, only);
    try {
      this.doc.transact(() => {
        if ((this.kind === 'chat' && only.has('messages')) || (this.kind === 'comments' && (only.has('threads') || this.losers.length))) this.bindAuthors(user);
      }, validatorOrigin);
    } catch (error) { console.error('document validation failed', this.kind, error); }
  }
  private allowed(user: User | undefined, v: Record<string, unknown>) {
    return !user || !this.options.mayModerate || v.author === user.id || this.options.mayModerate(user);
  }
  private ownerOf(item: Y.Item, user?: User) {
    return user ? this.owners.get(item.id.client) || user : undefined;
  }
  private bindAuthors(user?: User) {
    if (this.kind === 'chat') this.entries = this.bindArray(this.doc.getArray<unknown>('messages'), this.entries, user);
    if (this.kind === 'comments') this.bindThreads(user);
  }
  /**
   * Authors follow Yjs items: a new item belongs to the owner of the client that
   * inserted it, a retained item keeps its saved author, and a removal the user
   * may not make is put back.
   */
  private bindArray(arr: Y.Array<unknown>, previous: Map<string, SavedEntry>, user?: User): Map<string, SavedEntry> {
    const next = new Map<string, SavedEntry>();
    const retained = new Set<string>();
    let index = 0;
    for (let item = arr._start; item; item = item.right) {
      if (item.deleted) continue;
      for (let offset = 0; offset < item.length; offset++, index++) {
        const key = itemKey(item, offset);
        const raw = arr.get(index);
        if (!isRecord(raw)) continue;
        const saved = previous.get(key);
        if (saved) retained.add(key);
        const value = saved ? { ...raw, author: saved.value.author, authorName: saved.value.authorName } : bindAuthor(raw, this.ownerOf(item, user));
        next.set(key, { item, value, index });
      }
    }
    // Repair values only after walking the original item list.
    for (const [key, entry] of [...next]) {
      if (JSON.stringify(arr.get(entry.index)) !== JSON.stringify(entry.value)) {
        arr.delete(entry.index, 1); arr.insert(entry.index, [entry.value]);
        const replacement = itemAt(arr, entry.index);
        next.delete(key);
        next.set(itemKey(replacement), { ...entry, item: replacement });
      }
    }
    for (const [key, old] of previous) if (!next.has(key) && !retained.has(key) && !this.allowed(user, old.value)) {
      // A server replacement already retained this value.
      if ([...next.values()].some(e => e.value === old.value)) continue;
      const at = Math.min(old.index, arr.length);
      arr.insert(at, [old.value]);
      const item = itemAt(arr, at);
      next.set(itemKey(item), { ...old, item, index: at });
    }
    return next;
  }
  /**
   * Comment threads: each reply is its own item in the thread's message array and
   * each field its own map entry, so concurrent replies and resolutions merge.
   * Only the thread's author, the project owner or an admin may resolve it or
   * change its fields; a thread's author never changes.
   */
  private bindThreads(user?: User) {
    const threads = this.doc.getMap<unknown>('threads');
    const previous = this.threads, next = new Map<string, SavedThread>();
    for (const [key, raw] of [...threads]) {
      const old = previous.get(key);
      const messages = raw instanceof Y.Map ? raw.get('messages') : undefined;
      if (raw instanceof Y.Map && messages instanceof Y.Array && (!old || old.map === raw)) {
        if (user) {
          const fields = threadFields(raw);
          const want = old ? old.fields : { ...fields, author: this.ownerOf(threads._map.get(key)!, user)!.id };
          const free = old && this.allowed(user, old.fields);
          for (const k of new Set([...Object.keys(fields), ...Object.keys(want)])) {
            if ((free && k !== 'author') || JSON.stringify(fields[k]) === JSON.stringify(want[k])) continue;
            if (want[k] === undefined) raw.delete(k); else raw.set(k, want[k]);
          }
        }
        next.set(key, { map: raw, fields: threadFields(raw), messages: this.bindArray(messages, old?.messages || new Map(), user) });
      } else next.set(key, this.rebuildThread(threads, key, raw, old, user));
    }
    // Removing a thread removes its messages: allowed when the user may delete each (an empty thread, when they may
    // resolve it). Otherwise the messages they may not delete come back.
    for (const [key, old] of previous) {
      if (next.has(key)) continue;
      const values = savedValues(old), kept = values.filter(v => !this.allowed(user, v));
      if (!kept.length && (values.length || this.allowed(user, old.fields))) continue;
      next.set(key, this.writeThread(threads, key, old.fields, kept));
    }
    // Writes that lost a concurrent conflict still count: a reply to a thread someone replaced or deleted, a whole
    // thread written by an offline copy (converting an older JSON thread, say), or a permitted field change that
    // met a server repair. A stale write never deletes anything; it only adds what it did not observe.
    for (const lost of this.losers.splice(0)) {
      const owner = user ? this.owners.get(lost.item.id.client) || user : undefined;
      let current = next.get(lost.key);
      if (lost.field !== undefined) {
        if (current && lost.field !== 'author' && this.allowed(owner, current.fields)) {
          current.map.set(lost.field, lost.value);
          current.fields = threadFields(current.map);
        }
        continue;
      }
      const origin = lost.item.origin;
      const known = [...(origin && this.versions.get(`${origin.client}:${origin.clock}`) || []), ...(current ? savedValues(current) : [])];
      const fresh = lost.messages.map(withoutToken).filter(m => {
        const i = known.findIndex(k => JSON.stringify(k) === JSON.stringify(m));
        return i >= 0 ? (known.splice(i, 1), false) : true;
      });
      if (!fresh.length) continue;
      if (!current) next.set(lost.key, current = this.writeThread(threads, lost.key, this.lastFields.get(lost.key) || lost.fields, []));
      const arr = current.map.get('messages') as Y.Array<unknown>;
      arr.push(fresh.map(m => bindAuthor(m, owner)));
      current.messages = savedItems(arr);
    }
    for (const [key, t] of next) {
      const item = threads._map.get(key);
      if (item) this.versions.set(itemKey(item), savedValues(t));
      this.lastFields.set(key, t.fields);
    }
    this.threads = next;
  }
  /**
   * An older JSON thread, or a whole thread written over another, becomes a
   * per-message thread. Over a saved thread, a message equal to a saved one keeps
   * that saved value (once); the rest are new and belong to the writer.
   */
  private rebuildThread(threads: Y.Map<unknown>, key: string, raw: unknown, old: SavedThread | undefined, user?: User): SavedThread {
    const json = toSafeJson(raw, true);
    const record = isRecord(json) ? json : {};
    const incoming = (Array.isArray(record.messages) ? record.messages as unknown[] : []).filter(isRecord).map(withoutToken);
    const { messages: _, ...given } = withoutToken(record);
    const item = threads._map.get(key)!;
    this.versions.set(itemKey(item), incoming);
    const owner = this.ownerOf(item, user);
    if (!user || !owner) return this.writeThread(threads, key, given, incoming);
    if (!old) return this.writeThread(threads, key, { ...given, author: owner.id }, incoming.map(m => bindAuthor(m, owner)));
    const fields = this.allowed(user, old.fields) ? { ...given, author: old.fields.author } : old.fields;
    const pool = [...incoming], kept: Record<string, unknown>[] = [];
    for (const saved of savedValues(old)) {
      const i = pool.findIndex(m => JSON.stringify(m) === JSON.stringify(saved));
      if (i >= 0) { pool.splice(i, 1); kept.push(saved); }
      else if (!this.allowed(user, saved)) kept.push(saved);
    }
    return this.writeThread(threads, key, fields, [...kept, ...pool.map(m => bindAuthor(m, owner))]);
  }
  private writeThread(threads: Y.Map<unknown>, key: string, fields: Record<string, unknown>, messages: Record<string, unknown>[]): SavedThread {
    const map = new Y.Map<unknown>();
    for (const [k, v] of Object.entries(fields)) if (v !== undefined) map.set(k, v);
    const arr = new Y.Array<unknown>();
    arr.push(messages);
    map.set('messages', arr);
    threads.set(key, map);
    return { map, fields: threadFields(map), messages: savedItems(arr) };
  }
}

function withinThreads(item: Y.Item, threads: unknown) {
  for (let it: Y.Item | null = item; it; it = (it.parent as Y.AbstractType<unknown> | null)?._item ?? null) if (it.parent === threads) return true;
  return false;
}
type Lost = { key: string; item: Y.Item; messages: Record<string, unknown>[]; fields: Record<string, unknown>; field?: string; value?: unknown };
/**
 * Comment writes in this transaction that a concurrent write already deleted, read before Yjs collects them:
 * a whole thread that lost its key, messages added to a thread that was replaced or deleted earlier, and a
 * thread field that lost to a server repair.
 */
function lostWrites(tr: Y.Transaction, threads: Y.Map<unknown>): Lost[] {
  const out: Lost[] = [];
  const server = tr.doc.clientID;
  for (const [client, after] of tr.afterState) {
    const before = tr.beforeState.get(client) || 0;
    if (after <= before || client === server) continue;
    const structs = tr.doc.store.clients.get(client) || [];
    for (let i = structs.length - 1; i >= 0 && structs[i].id.clock + structs[i].length > before; i--) {
      const s = structs[i];
      if (!(s instanceof Y.Item) || !s.deleted || s.id.clock < before) continue;
      if (s.parent === threads && s.parentSub !== null) {
        const winner = threads._map.get(s.parentSub);
        if (winner && winner.id.client !== client) out.push({ key: s.parentSub, item: s, ...rawThread(s.content.getContent()[0]) });
        continue;
      }
      const parent = s.parent as Y.AbstractType<unknown> | null;
      const holder = parent?._item;
      if (parent instanceof Y.Array && holder?.parentSub === 'messages') {
        // a reply in a thread already gone before this transaction
        const thread = holder.parent as Y.Map<unknown>, threadItem = thread._item;
        if (threadItem?.parent !== threads || !threadItem.deleted || Y.isDeleted(tr.deleteSet, threadItem.id) || threadItem.parentSub === null) continue;
        const messages = s.content.getContent().map((m): unknown => toSafeJson(m, true)).filter(isRecord);
        if (messages.length) out.push({ key: threadItem.parentSub, item: s, messages, fields: rawThread(thread).fields });
      } else if (parent instanceof Y.Map && holder?.parent === threads && !holder.deleted && s.parentSub !== null && s.parentSub !== 'messages' && holder.parentSub !== null) {
        const winner = parent._map.get(s.parentSub);
        if (winner && winner.id.client === server) out.push({ key: holder.parentSub, item: s, messages: [], fields: {}, field: s.parentSub, value: s.content.getContent()[0] });
      }
    }
  }
  return out;
}
/** The fields and messages a (possibly deleted, not yet collected) thread value held. */
function rawThread(value: unknown): { fields: Record<string, unknown>; messages: Record<string, unknown>[] } {
  if (value instanceof Y.Map) {
    const fields: Record<string, unknown> = {}, messages: Record<string, unknown>[] = [];
    for (const [key, item] of value._map) {
      const [v] = item.content.getContent();
      if (key !== 'messages') { if (isPlainData(v) && !UNSAFE_KEYS.has(key)) fields[key] = v; continue; }
      if (v instanceof Y.Array) for (let it = v._start; it; it = it.right) for (const m of it.content.getContent()) {
        const json = toSafeJson(m, true);
        if (isRecord(json)) messages.push(json);
      }
    }
    return { fields: cleanDisplay(fields, true), messages };
  }
  const json = toSafeJson(value, true);
  if (!isRecord(json)) return { fields: {}, messages: [] };
  const { messages, ...fields } = json;
  return { fields: cleanDisplay(fields, true), messages: Array.isArray(messages) ? (messages as unknown[]).filter(isRecord) : [] };
}

function bindAuthor(r: Record<string, unknown>, owner?: User) {
  return owner ? { ...r, author: owner.id, authorName: owner.name } : r;
}
