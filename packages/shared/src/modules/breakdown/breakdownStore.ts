import { applyTextDiff } from '../../kernel/text/yTextDiff.js';
export { applyTextDiff } from '../../kernel/text/yTextDiff.js';
/**
 * Breakdown data that is not in the script text, kept in the project's shared
 * Yjs document (`project:<id>`) next to the characters, locations and elements
 * records: elements added to a scene by hand, the sheet's notes, and the
 * snapshot of the scene taken when its breakdown was last reviewed.
 *
 * Every value has its own key in one flat map, so two people working on the
 * same sheet never overwrite each other's additions:
 *   `<docId>|<sceneId>|n`          marks that the sheet has notes; the text itself
 *                                  is the shared text `bdnote:<docId>|<sceneId>`, so
 *                                  two people writing notes at once both keep theirs
 *                                  (an older plain string here is still read)
 *   `<docId>|<sceneId>|s`          SceneSnapshot
 *   `<docId>|<sceneId>|i|<id>`     ManualItem referencing an immutable element id
 */
import * as Y from 'yjs';
import { type ManualItem, categoryOf, elementKey, elementName } from './breakdown.js';
import type { SceneSnapshot } from './sceneRefs.js';
import { aliasResolver, projectAliases } from './aliases.js';
import { canonicalName } from '../../kernel/document/namedRecords.js';

export const BREAKDOWN_MAP = 'breakdown';
/** The scene a deleted scene's sheet came from, when it is kept under another id (`[docId, sceneId]` → scene id). */
export const REMOVED_ORIGINS_MAP = 'removedSceneOrigins';
/** Which scene each scene of an imported file became: `[docId, file scene id]` → scene id. */
export const IMPORTED_SCENE_IDS_MAP = 'importedSceneIds';
/**
 * What the file had for each scene it last imported into (`[docId, scene id]` → fingerprint of the file
 * scene's items, notes and review), so importing the same content again leaves the sheet as people left it.
 */
export const IMPORTED_SCENE_DATA_MAP = 'importedSceneData';

export interface SceneRecord {
  items: ManualItem[];
  notes: string;
  snapshot?: SceneSnapshot;
}

/**
 * Ids in a key are escaped, so an id holding the separator (possible in an
 * imported file) cannot split wrongly or match another scene's prefix. Ids
 * Inkwell makes have neither character, so their keys are unchanged.
 */
const encodeId = (id: string) => id.replace(/%/g, '%25').replace(/\|/g, '%7C');
const decodeId = (id: string) => id.replace(/%7C/gi, '|').replace(/%25/g, '%');

const prefix = (docId: string, sceneId: string) => `${encodeId(docId)}|${encodeId(sceneId)}|`;

function parseKey(k: string): { docId: string; sceneId: string; field: string; rest: string } | null {
  const a = k.indexOf('|');
  const b = a < 0 ? -1 : k.indexOf('|', a + 1);
  if (b < 0) return null;
  const tail = k.slice(b + 1);
  return { docId: decodeId(k.slice(0, a)), sceneId: decodeId(k.slice(a + 1, b)), field: tail[0] || '', rest: tail.slice(2) };
}

const isSnapshot = (v: unknown): v is SceneSnapshot => !!v && typeof v === 'object' && typeof (v as SceneSnapshot).hash === 'string' && typeof (v as SceneSnapshot).number === 'string' && typeof (v as SceneSnapshot).heading === 'string';
const isItem = (v: unknown): v is ManualItem => !!v && typeof v === 'object' && typeof (v as ManualItem).name === 'string' && typeof (v as ManualItem).category === 'string' && !!(v as ManualItem).name.trim();

/** Every scene record of one script, keyed by scene id (malformed entries are skipped). */
export function readSceneRecords(project: Y.Doc, docId: string): Record<string, SceneRecord> {
  // keyed by scene ids, which come from imported files: no prototype, so an id like "constructor" is just an id
  const out: Record<string, SceneRecord> = Object.create(null);
  let resolver: ReturnType<typeof elementResolver> | undefined, aliases: ReturnType<typeof projectAliases> | undefined;
  const res = () => (resolver ||= elementResolver(project));
  project.getMap<unknown>(BREAKDOWN_MAP).forEach((v, k) => {
    const p = parseKey(k);
    if (!p || p.docId !== docId) return;
    const rec = () => (out[p.sceneId] ||= { items: [], notes: '' });
    if (p.field === 'n') {
      const notes = noteText(project, docId, p.sceneId, v);
      if (notes.trim()) rec().notes = notes;
    } else if (p.field === 's' && isSnapshot(v)) rec().snapshot = v;
    else if (p.field === 'i' && isItem(v)) {
      const category = categoryOf(v.category);
      const name = elementName(category, v.name);
      // added under an element's old name by someone who had not seen the rename: it is the renamed element
      const to = (typeof v.elementId === 'string' ? res().all[v.elementId] : res().byName(elementKey(category, name))) || (typeof v.elementId === 'string' ? undefined : (aliases ||= projectAliases(project))(elementKey(category, name)));
      const item = { category, name: to ? to.name : name };
      const identity = typeof v.elementId === 'string' ? v.elementId : to && 'id' in to ? to.id : undefined;
      if (identity) Object.defineProperty(item, 'elementId', { value: identity, enumerable: false });
      rec().items.push(item);
    }
  });
  for (const r of Object.values(out)) {
    const seen = new Set<string>();
    r.items = r.items.filter((i) => {
      const k = elementKey(i.category, i.name);
      return !seen.has(k) && !!seen.add(k);
    });
  }
  for (const r of Object.values(out)) r.items.sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
  return out;
}

export function manualItemsOf(records: Record<string, SceneRecord>): Record<string, ManualItem[]> {
  const out: Record<string, ManualItem[]> = Object.create(null);
  for (const [id, r] of Object.entries(records)) if (r.items.length) out[id] = r.items;
  return out;
}

export function notesOf(records: Record<string, SceneRecord>): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  for (const [id, r] of Object.entries(records)) if (r.notes.trim()) out[id] = r.notes;
  return out;
}

/** What can be typed into a sheet's notes. */
export const MAX_NOTE = 5000;
/** What a sheet's notes can hold: room for a moved sheet's notes on top of its own. */
export const MAX_NOTE_STORED = MAX_NOTE * 2 + 1;
export const MAX_ELEMENT_NAME = 120;

/** The shared text holding a sheet's notes. */
export function sceneNoteText(project: Y.Doc, docId: string, sceneId: string): Y.Text {
  return project.getText(`bdnote:${encodeId(docId)}|${encodeId(sceneId)}`);
}

/** The notes text if it can be had (a client could have put another kind of value under its name). */
export function safeNoteText(project: Y.Doc, docId: string, sceneId: string): Y.Text | null {
  try {
    return sceneNoteText(project, docId, sceneId);
  } catch {
    return null;
  }
}

function noteText(project: Y.Doc, docId: string, sceneId: string, marker: unknown): string {
  const t = safeNoteText(project, docId, sceneId)?.toString() ?? '';
  return t || (typeof marker === 'string' ? marker : '');
}

/** Set a sheet's notes. Only the part that changed is written, so concurrent edits merge. */
export function setSceneNotes(project: Y.Doc, docId: string, sceneId: string, notes: string) {
  const m = project.getMap<unknown>(BREAKDOWN_MAP);
  const k = prefix(docId, sceneId) + 'n';
  const t = safeNoteText(project, docId, sceneId);
  if (!t) return;
  project.transact(() => {
    const marker = m.get(k);
    // an older plain-string note moves into the shared text first
    if (typeof marker === 'string' && !t.length) t.insert(0, marker);
    applyTextDiff(t, notes.slice(0, MAX_NOTE_STORED));
    // the marker stays once set: clearing it while someone else types would hide their text
    if (t.length && marker !== 1) m.set(k, 1);
  });
}

/** Add an element to a scene by hand. Returns its key, or null when the name is empty. */
export function addManualItem(project: Y.Doc, docId: string, sceneId: string, item: ManualItem): string | null {
  const category = categoryOf(item.category);
  const name = elementName(category, item.name).slice(0, MAX_ELEMENT_NAME);
  if (!name) return null;
  const key = typeof item.elementId === 'string' ? item.elementId : createElement(project, category, name);
  const m = project.getMap<unknown>(BREAKDOWN_MAP);
  const k = `${prefix(docId, sceneId)}i|${key}`;
  project.transact(() => {
    // adding it again (in other capitals) keeps the name it already has
    if (!isItem(m.get(k))) m.set(k, { category, name, elementId: key });
    // someone who knowingly adds a name an element was renamed from means a new element of that name
    freeElementName(project, key);
  });
  return key;
}

/** Remove an element from a scene, with every entry that stands for it there (old names that forward to it included). */
export function removeManualItem(project: Y.Doc, docId: string, sceneId: string, key: string) {
  const m = project.getMap<unknown>(BREAKDOWN_MAP);
  const res = elementResolver(project);
  const resolve = (key: string) => res.byId(key);
  const target = resolve(key)?.id ?? key;
  const start = `${prefix(docId, sceneId)}i|`;
  project.transact(() => {
    for (const k of [...m.keys()]) {
      if (!k.startsWith(start)) continue;
      const item = k.slice(start.length);
      if (item === key || (resolve(item)?.id ?? item) === target) m.delete(k);
    }
  });
}

export function setSceneSnapshot(project: Y.Doc, docId: string, sceneId: string, snapshot: SceneSnapshot | null) {
  const m = project.getMap<unknown>(BREAKDOWN_MAP);
  const k = prefix(docId, sceneId) + 's';
  if (snapshot) m.set(k, { number: snapshot.number, heading: snapshot.heading, hash: snapshot.hash, ...(snapshot.omitted ? { omitted: true } : {}) });
  else if (m.has(k)) m.delete(k);
}

/** Drop everything kept for a scene (used to discard the sheet of a deleted scene). */
export function removeSceneRecord(project: Y.Doc, docId: string, sceneId: string) {
  const m = project.getMap<unknown>(BREAKDOWN_MAP);
  const p = prefix(docId, sceneId);
  project.transact(() => {
    for (const k of [...m.keys()]) if (k.startsWith(p)) m.delete(k);
    const t = safeNoteText(project, docId, sceneId);
    if (t?.length) t.delete(0, t.length);
  });
}

/**
 * Move a scene's hand-made breakdown to another scene (used when a scene was
 * deleted and rewritten): items are merged, notes are appended, and the
 * target keeps its own review state (with `sameScene`, the sheet is the same
 * scene under a new id, and its review moves too when the target has none).
 * Nothing is ever cut short: when the two notes together would not fit,
 * nothing is moved and the result is false.
 */
export function moveSceneRecord(project: Y.Doc, docId: string, fromScene: string, toScene: string, sameScene = false): boolean {
  if (fromScene === toScene) return true;
  const m = project.getMap<unknown>(BREAKDOWN_MAP);
  const from = prefix(docId, fromScene);
  const to = prefix(docId, toScene);
  const note = noteText(project, docId, fromScene, m.get(from + 'n'));
  const cur = noteText(project, docId, toScene, m.get(to + 'n'));
  const merged = cur.trim() === note.trim() ? cur : cur.trim() ? `${cur.trimEnd()}\n${note}` : note;
  if (note.trim() && merged.length > MAX_NOTE_STORED) return false;
  project.transact(() => {
    if (note.trim()) setSceneNotes(project, docId, toScene, merged);
    for (const k of [...m.keys()]) {
      if (!k.startsWith(from)) continue;
      const tail = k.slice(from.length);
      if (tail.startsWith('i|') || (sameScene && tail === 's' && !m.has(to + 's'))) m.set(to + tail, m.get(k));
      m.delete(k);
    }
    const t = safeNoteText(project, docId, fromScene);
    if (t?.length) t.delete(0, t.length);
  });
  return true;
}

/** After a project is duplicated its documents have new ids: carry the breakdown data over. */
export function remapBreakdownDocs(project: Y.Doc, idMap: Map<string, string>) {
  const m = project.getMap<unknown>(BREAKDOWN_MAP);
  project.transact(() => {
    // maps keyed `[docId, sceneId]`: where each deleted scene's sheet came from, and which
    // scene each scene of an imported file became
    for (const name of [REMOVED_ORIGINS_MAP, IMPORTED_SCENE_IDS_MAP, IMPORTED_SCENE_DATA_MAP]) {
      const origins = project.getMap<unknown>(name);
      for (const [k, v] of [...origins.entries()]) {
        let key: unknown;
        try {
          key = JSON.parse(k);
        } catch {
          continue;
        }
        if (!Array.isArray(key) || key.length !== 2 || typeof key[0] !== 'string') continue;
        const next = idMap.get(key[0]);
        if (!next) continue;
        origins.set(JSON.stringify([next, key[1]]), v);
        origins.delete(k);
      }
    }
    for (const k of [...m.keys()]) {
      const p = parseKey(k);
      const next = p && idMap.get(p.docId);
      if (!p || !next) continue;
      if (p.field === 'n') {
        // the note's text follows the script to its new id
        const from = safeNoteText(project, p.docId, p.sceneId);
        const to = safeNoteText(project, next, p.sceneId);
        const text = noteText(project, p.docId, p.sceneId, m.get(k));
        if (text && to && !to.length) to.insert(0, text);
        if (from?.length) from.delete(0, from.length);
        m.set(encodeId(next) + k.slice(k.indexOf('|')), 1);
      } else m.set(encodeId(next) + k.slice(k.indexOf('|')), m.get(k));
      m.delete(k);
    }
  });
}

// ---------------------------------------------------------------------------
// Entities: one record per character, location and element in the project

export interface ElementRecord {
  id?: string;
  /**
   * Random token set when the element is first created and kept by every
   * copy of it (exports, duplicates). Two records under the same identity
   * are the same element only when their origins agree.
   */
  origin?: string;
  name: string;
  category: string;
  notes?: string;
  status?: string;
  source?: string;
  department?: string;
}

/** Element fields kept one key per field, so two people editing different fields both keep theirs. */
export const ELEMENT_FIELDS_MAP = 'elementFields';
/** Renamed elements (see aliases.ts). */
export const ELEMENT_ALIASES_MAP = 'elementAliases';
/** Historical names: `{ id, key, t }` entries, newest claim of a name wins. */
export const ELEMENT_FORMER_NAMES_MAP = 'elementFormerNames';
/**
 * Every identity ever given to an element (id → true). Entries are never
 * removed and are outside the undo history, so an identity is never handed
 * out twice: a stale or offline edit of a deleted element cannot reach a new one.
 */
export const ELEMENT_ALLOCATIONS_MAP = 'elementAllocations';
/** Each element's origin (identity → token, see `ElementRecord.origin`), kept apart so stored records keep their shape. */
export const ELEMENT_ORIGINS_MAP = 'elementOrigins';
/** Longest element identity kept (imports included). */
export const MAX_ELEMENT_ID = 500;
export const ELEMENT_FIELDS = ['notes', 'status', 'source', 'department', 'name'] as const;
export type ElementField = (typeof ELEMENT_FIELDS)[number];
const fieldKey = (key: string, field: string) => `${key}|${field}`;
const isField = (f: string): f is ElementField => (ELEMENT_FIELDS as readonly string[]).includes(f);
const MAX_FIELD = 20000;

/** Causal successors win; concurrent entries use a hybrid counter and writer id. */
export function fieldCounter(t: unknown): bigint {
  if (typeof t === 'number') return Number.isSafeInteger(t) && t >= 0 ? BigInt(t) : 0n;
  return typeof t === 'string' && /^\d{1,20}$/.test(t) ? BigInt(t) : 0n;
}
/** A stored field value: text and its counter (older plain strings count as oldest). */
function fieldValue(v: unknown): { v: string; t: bigint } | null {
  if (typeof v === 'string') return { v, t: 0n };
  if (v && typeof v === 'object' && typeof (v as { v?: unknown }).v === 'string') return { v: (v as { v: string }).v, t: fieldCounter((v as { t?: unknown }).t) };
  return null;
}
type Identity = { w: string; t: string };
/**
 * One stored value of a field. `identity` is its storage key (`w`) and counter;
 * `seen` is what its writer had observed: for each storage key of the field, the
 * highest counter seen there. Older entries name the exact entries they observed
 * (`sup` and `ancestors`), which are still read.
 */
type Stamped = { v: string; t: bigint; w: string; identity?: Identity; seen?: Map<string, bigint>; marks?: Map<string, bigint>; ancestors?: Identity[] };
function fieldCandidates(project: Y.Doc): Map<string, Stamped[]> {
  const groups = new Map<string, Stamped[]>(), legacy = projectAliases(project);
  project.getMap<unknown>(ELEMENT_FIELDS_MAP).forEach((raw, k) => {
    const p = parseFieldKey(k), value = fieldValue(raw);
    if (!p || !value) return;
    const r = raw as { t?: unknown; sup?: Identity; ancestors?: Identity[]; seen?: unknown };
    const valid = (x: unknown): x is Identity => !!x && typeof x === 'object' && typeof (x as Identity).w === 'string' && typeof (x as Identity).t === 'string';
    const ancestors = [r?.sup, ...(Array.isArray(r?.ancestors) ? r.ancestors : [])].filter(valid);
    const seen = new Map<string, bigint>();
    if (r?.seen && typeof r.seen === 'object' && !Array.isArray(r.seen)) {
      for (const [w, c] of Object.entries(r.seen as Record<string, unknown>)) if (typeof c === 'string' || typeof c === 'number') seen.set(w, fieldCounter(c));
    }
    const key = fieldKey(legacy(p.key)?.key ?? p.key, p.field);
    const entries = groups.get(key) || [];
    entries.push({ ...value, w: p.writer.split(':')[0], identity: { w: k, t: typeof r?.t === 'string' || typeof r?.t === 'number' ? String(r.t) : '0' }, seen, marks: new Map(seen), ancestors });
    groups.set(key, entries);
  });
  // only storage keys the field has count: anything else in what a writer saw is ignored
  for (const entries of groups.values()) {
    const keys = new Set(entries.map(e => e.identity!.w));
    for (const e of entries) {
      for (const w of [...e.seen!.keys()]) if (!keys.has(w)) e.seen!.delete(w);
      if (e.ancestors!.some(id => !keys.has(id.w))) e.ancestors = e.ancestors!.filter(id => keys.has(id.w));
    }
  }
  return groups;
}
/** A write beats every entry its writer had seen; entries no one has seen are ordered by counter. */
function fieldWinner(entries: Stamped[]): Stamped | undefined {
  // An entry never supersedes itself. If hostile pointers (cycles) leave no entry standing,
  // fall back to ordering every entry, so a field with values always has one.
  const at = new Map(entries.map(e => [e.identity?.w, e]));
  const superseded = new Set<Stamped>();
  for (const f of entries) {
    for (const [w, c] of f.seen || []) {
      const e = at.get(w);
      if (e && e !== f && c >= e.t) superseded.add(e);
    }
    for (const id of f.ancestors || []) {
      const e = at.get(id.w);
      if (e && e !== f && e.identity!.t === id.t) superseded.add(e);
    }
  }
  const standing = entries.filter(e => !superseded.has(e));
  return (standing.length ? standing : entries).reduce<Stamped | undefined>((best, e) => !best || newer(e, best) ? e : best, undefined);
}
/**
 * What a new write of a field has observed: for each storage key the field has,
 * the highest counter seen there (bounded by the number of writers, whatever the history).
 */
function observedCounters(entries: Stamped[]): Map<string, bigint> {
  const seen = new Map<string, bigint>();
  const note = (w: string, c: bigint) => { if (!seen.has(w) || seen.get(w)! < c) seen.set(w, c); };
  for (const e of entries) if (e.identity) note(e.identity.w, e.t);
  for (const e of entries) {
    for (const [w, c] of e.seen || []) note(w, c);
    for (const id of e.ancestors || []) note(id.w, fieldCounter(id.t));
  }
  return seen;
}
/** Newest wins; on the same moment, the writer and then the text decide (so every copy picks the same). */
const newer = (a: Stamped, b: Stamped) => a.t > b.t || (a.t === b.t && (a.w > b.w || (a.w === b.w && a.v > b.v)));

/**
 * Field keys: `<element key>|<field>|<writer>`. Each copy of the project (each
 * browser) writes its own key, so two edits of one field never overwrite each
 * other in storage; readers take the newest. An older `<key>|<field>` form is
 * still read.
 */
function parseFieldKey(k: string): { key: string; field: ElementField; writer: string } | null {
  const parts = k.split('|');
  if (parts.length >= 3 && /^\d+(?::\d+)?$/.test(parts[parts.length - 1]) && isField(parts[parts.length - 2])) return { key: parts.slice(0, -2).join('|'), field: parts[parts.length - 2] as ElementField, writer: parts[parts.length - 1] };
  if (parts.length >= 2 && isField(parts[parts.length - 1])) return { key: parts.slice(0, -1).join('|'), field: parts[parts.length - 1] as ElementField, writer: '' };
  return null;
}
const writerKey = (key: string, field: string, writer: number | string) => `${key}|${field}|${writer}`;

/** Follow renames from `key` (in a project, or in a map of forward entries); null when it was never renamed. */
export function resolveAlias(src: Y.Doc | Y.Map<unknown> | Map<string, unknown>, key: string): { key: string; name: string } | null {
  if (src instanceof Y.Doc) return projectAliases(src)(key);
  return aliasResolver(src.entries() as Iterable<[string, unknown]>)(key);
}

interface NamedRecord {
  id: string;
  name: string;
}

/**
 * Every element record with its fields, one plain object per element under
 * its current name. A record or field written under an element's old name (by
 * someone who had not seen the rename) joins the renamed element, the newest
 * value of each field winning. Values of the wrong type are ignored, so a
 * damaged entry can't break a view or an export.
 */
/** Records indexed by immutable identity. Legacy forwards are read without rewriting storage. */
export function elementRecordsById(project: Y.Doc, uniqueNames = true): Record<string, ElementRecord> {
  const out: Record<string, ElementRecord> = Object.create(null);
  const legacy = projectAliases(project);
  const origins = project.getMap<unknown>(ELEMENT_ORIGINS_MAP);
  project.getMap<unknown>('elements').forEach((v, id) => {
    if (!v || typeof v !== 'object') return;
    const r = v as Record<string, unknown>;
    if (typeof r.name !== 'string' || typeof r.category !== 'string' || !r.name.trim()) return;
    const to = legacy(id);
    const target = to?.key ?? id;
    const origin = origins.get(target);
    out[target] ||= { id: target, name: to?.name ?? r.name.slice(0, MAX_ELEMENT_NAME), category: categoryOf(r.category), ...(typeof origin === 'string' && origin ? { origin: origin.slice(0, MAX_ELEMENT_ID) } : {}) };
    for (const f of ELEMENT_FIELDS) if (f !== 'name' && typeof r[f] === 'string') out[target][f] = (r[f] as string).slice(0, MAX_FIELD);
  });
  const best = new Map<string, Stamped>();
  for (const [key, entries] of fieldCandidates(project)) {
    const winner = fieldWinner(entries);
    if (winner) best.set(key, winner);
  }
  for (const [key, val] of best) {
    const i = key.lastIndexOf('|'), id = key.slice(0, i), f = key.slice(i + 1) as ElementField;
    if (!out[id]) continue;
    // an empty value is an unset field (how Undo takes a field back to having no value)
    if (f !== 'name' && !val.v) delete out[id][f];
    else if (f !== 'name' || val.v.trim()) out[id][f] = val.v.slice(0, f === 'name' ? MAX_ELEMENT_NAME : MAX_FIELD);
  }
  if (uniqueNames) {
    const used = new Set<string>();
    const priority = (id: string) => best.get(fieldKey(id, 'name')) || { v: '', t: -1n, w: id };
    for (const id of Object.keys(out).sort((a, b) => newer(priority(a), priority(b)) ? -1 : newer(priority(b), priority(a)) ? 1 : a.localeCompare(b))) {
      const r = out[id];
      if (used.has(elementKey(r.category, r.name))) {
        const original = project.getMap<unknown>('elements').get(id);
        r.name = original && typeof original === 'object' && typeof (original as ElementRecord).name === 'string' ? (original as ElementRecord).name : id;
        // still taken (e.g. a restored element whose name someone reused): the first free "Name (2)", "Name (3)"…
        if (used.has(elementKey(r.category, r.name))) {
          const base = r.name;
          for (let n = 2; used.has(elementKey(r.category, r.name)); n++) r.name = `${base} (${n})`;
        }
      }
      used.add(elementKey(r.category, r.name));
    }
  }
  return out;
}

/**
 * A resolver over one reading of the project's elements (cheaper than
 * resolving one key at a time). `byId` reads `key` as an identity: a live
 * identity is that element and a deleted one is nothing, then current names,
 * the newest former name and legacy forwards. `byName` reads `key` as a name
 * (references without an id): current names come first.
 */
export interface ElementResolver {
  all: Record<string, ElementRecord>;
  byId: (key: string) => ElementRecord | undefined;
  byName: (key: string) => ElementRecord | undefined;
  /** For an identity that was given out and is gone: the name and category it last had, as far as known. */
  removed: (id: string) => { name?: string; category?: string } | undefined;
}
export function elementResolver(project: Y.Doc): ElementResolver {
  const all = elementRecordsById(project);
  const allocated = project.getMap<unknown>(ELEMENT_ALLOCATIONS_MAP);
  let names: Map<string, ElementRecord> | undefined;
  const current = (key: string) => {
    if (!names) {
      names = new Map();
      for (const r of Object.values(all)) if (!names.has(elementKey(r.category, r.name))) names.set(elementKey(r.category, r.name), r);
    }
    return names.get(key);
  };
  let aliases: ReturnType<typeof projectAliases> | undefined;
  const historical = (key: string) => {
    let found: ElementRecord | undefined, best = -Infinity;
    project.getMap<unknown>(ELEMENT_FORMER_NAMES_MAP).forEach((v) => {
      if (!v || typeof v !== 'object') return;
      const r = v as { id?: unknown; key?: unknown; t?: unknown };
      if (r.key === key && typeof r.id === 'string' && typeof r.t === 'number' && Number.isFinite(r.t) && Object.hasOwn(all, r.id) && (r.t > best || (r.t === best && r.id > (found?.id || '')))) {
        found = all[r.id]; best = r.t;
      }
    });
    if (found) return found;
    const old = (aliases ||= projectAliases(project))(key);
    return old && Object.hasOwn(all, old.key) ? all[old.key] : undefined;
  };
  return {
    all,
    byId: (key) => {
      if (Object.hasOwn(all, key)) return all[key];
      // an identity that was given out and is gone is a deleted element: never another one
      if (allocated.has(key)) return undefined;
      return current(key) || historical(key);
    },
    byName: (key) => current(key) || (Object.hasOwn(all, key) ? all[key] : undefined) || historical(key),
    removed: (id) => {
      if (Object.hasOwn(all, id) || !allocated.has(id)) return undefined;
      const v = allocated.get(id) as { name?: unknown; category?: unknown } | true;
      const name = v && typeof v === 'object' && typeof v.name === 'string' ? v.name.slice(0, MAX_ELEMENT_NAME) : undefined;
      const category = v && typeof v === 'object' && typeof v.category === 'string' ? categoryOf(v.category) : undefined;
      return { ...(name ? { name } : {}), ...(category ? { category } : {}) };
    },
  };
}

/**
 * What an element reference stands for. A reference with an identity is that
 * element, or a deleted one (never another element that took its name); one
 * without an identity (older data) goes by name.
 */
export function elementRefOf(res: ElementResolver, ref: { elementId?: string; key: string }): { id: string | null; record?: ElementRecord; deleted: boolean } {
  if (ref.elementId) {
    const record = Object.hasOwn(res.all, ref.elementId) ? res.all[ref.elementId] : undefined;
    return { id: ref.elementId, record, deleted: !record };
  }
  const record = res.byName(ref.key);
  return { id: record?.id ?? null, record, deleted: false };
}

export interface ElementUsageRow<T> {
  /** `id:<identity>`, or `name:<key>` for uses of a name no element has yet. */
  row: string;
  id: string | null;
  record?: ElementRecord;
  /** Uses of an element that was deleted (detached tags): never merged into a live element. */
  deleted: boolean;
  name: string;
  category: string;
  uses: T[];
}

/**
 * Uses of elements (tags, hand-added items…) grouped by the element they
 * stand for, by identity. With `records`, every live element gets a row too.
 */
export function elementUsage<T extends { elementId?: string; key: string; name: string; category: string }>(res: ElementResolver, uses: T[], records = true): ElementUsageRow<T>[] {
  const rows = new Map<string, ElementUsageRow<T>>();
  for (const use of uses) {
    const ref = elementRefOf(res, use);
    const row = ref.id ? 'id:' + ref.id : 'name:' + use.key;
    let r = rows.get(row);
    if (!r) rows.set(row, (r = { row, id: ref.id, record: ref.record, deleted: ref.deleted, name: ref.record?.name ?? use.name, category: ref.record?.category ?? categoryOf(use.category), uses: [] }));
    r.uses.push(use);
  }
  if (records) for (const rec of Object.values(res.all)) if (!rows.has('id:' + rec.id)) rows.set('id:' + rec.id, { row: 'id:' + rec.id, id: rec.id!, record: rec, deleted: false, name: rec.name, category: rec.category, uses: [] });
  return [...rows.values()];
}

/** Identity takes precedence over current names, then the newest former name. A deleted identity resolves to nothing. */
export function resolveElement(project: Y.Doc, key: string): ElementRecord | undefined {
  return elementResolver(project).byId(key);
}

/** References without an id use current names before historical names. */
export function resolveElementName(project: Y.Doc, key: string): ElementRecord | undefined {
  return elementResolver(project).byName(key);
}

export function readElementRecords(project: Y.Doc): Record<string, ElementRecord> {
  const out: Record<string, ElementRecord> = Object.create(null);
  for (const r of Object.values(elementRecordsById(project))) {
    const { id, origin } = r;
    delete r.id;
    delete r.origin;
    Object.defineProperty(r, 'id', { value: id, enumerable: false });
    if (origin) Object.defineProperty(r, 'origin', { value: origin, enumerable: false });
    out[elementKey(r.category, r.name)] = r;
  }
  return out;
}

export function readElementRecord(project: Y.Doc, key: string): ElementRecord | undefined {
  return resolveElement(project, key);
}

/** A random token, unique to this copy of the project. */
export function newElementOrigin(project: Y.Doc): string {
  return project.clientID.toString(36) + '-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
}

/** Whether an identity was ever given out (or is still referenced by stored entries). */
export function elementIdentityTaken(project: Y.Doc, id: string): boolean {
  if (project.getMap(ELEMENT_ALLOCATIONS_MAP).has(id) || project.getMap('elements').has(id) || projectAliases(project)(id)) return true;
  // older projects kept no allocations: leftover field entries also mark an identity as used
  for (const k of project.getMap<unknown>(ELEMENT_FIELDS_MAP).keys()) if (parseFieldKey(k)?.key === id) return true;
  return false;
}

/** The identity for a new element named `key`: the key itself the first time, then a fresh one. */
export function newElementIdentity(project: Y.Doc, key: string): string {
  if (!elementIdentityTaken(project, key)) return key;
  let id: string;
  do id = key.slice(0, MAX_ELEMENT_ID - 40) + '~' + newElementOrigin(project);
  while (elementIdentityTaken(project, id));
  return id;
}

/** Store a new element under an identity no one has had, and mark the identity used for good. */
export function allocateElement(project: Y.Doc, id: string, record: ElementRecord) {
  project.transact(() => {
    project.getMap(ELEMENT_ALLOCATIONS_MAP).set(id, true);
    project.getMap(ELEMENT_ORIGINS_MAP).set(id, record.origin || newElementOrigin(project));
    const { id: _id, origin: _origin, ...rest } = record;
    project.getMap('elements').set(id, rest);
  });
}

/** Explicit creation uses current names only, so a former name can be reused (as a new identity). */
export function createElement(project: Y.Doc, category: string, name: string): string {
  const all = elementRecordsById(project), key = elementKey(category, name);
  const current = Object.values(all).find(r => elementKey(r.category, r.name) === key);
  if (current) return current.id!;
  const id = newElementIdentity(project, key);
  allocateElement(project, id, { name, category });
  return id;
}

export function patchElement(project: Y.Doc, key: string, base: { name: string; category: string }, patch: Partial<ElementRecord>) {
  const current = resolveElement(project, key);
  const target = current?.id ?? key;
  // a write to a deleted identity (stale, or made offline) is dropped: it must not bring the element back
  if (!current && project.getMap(ELEMENT_ALLOCATIONS_MAP).has(target)) return;
  const fields = project.getMap<unknown>(ELEMENT_FIELDS_MAP);
  const legacy = projectAliases(project);

  project.transact(() => {
    if (!current) allocateElement(project, target, { name: base.name, category: base.category });
    for (const [f, v] of Object.entries(patch)) {
      if (!isField(f) || typeof v !== 'string' || current?.[f] === v) continue;
      const entries = fieldCandidates(project).get(fieldKey(target, f)) || [];
      // Every observed entry becomes an ancestor below, so the new value already beats all of them.
      // The counter only orders it against writes it never saw, so it is simply the local clock:
      // concurrent edits keep chronological order whatever counters others wrote, and it is always valid.
      const t = BigInt(Math.max(0, Math.floor(Date.now())));
      if (f === 'name' && current) {
        // which element most recently had a name: a logical counter over every recorded name change
        const former = project.getMap<unknown>(ELEMENT_FORMER_NAMES_MAP);
        let last = 0;
        former.forEach((r) => { const n = r && typeof r === 'object' ? (r as { t?: unknown }).t : undefined; if (typeof n === 'number' && Number.isSafeInteger(n) && n > last && n < Number.MAX_SAFE_INTEGER) last = n; });
        const order = last + 1;
        former.set(target + '|new|' + project.clientID + '|' + t, { id: target, key: elementKey(current.category, v), t: order });
        former.set(target + '|' + project.clientID + '|' + t, { id: target, key: elementKey(current.category, current.name), t: order });
      }
      // Every recorded mark counts when choosing the key, including marks for keys the field no longer
      // has (an entry naming a key at some counter supersedes whatever is written there at or below it).
      const marks = observedCounters(entries);
      for (const e of entries) for (const [w, c] of e.marks || []) if (!marks.has(w) || marks.get(w)! < c) marks.set(w, c);
      // Counters under one storage key only ever go up, so a high-water mark covers exactly what was
      // seen there: when the clock is behind what that key already had (or someone else marked there),
      // the write goes to a fresh key of this writer instead.
      let destination = writerKey(target, f, project.clientID);
      let suffix = 0;
      while (marks.has(destination) && marks.get(destination)! >= t) destination = writerKey(target, f, `${project.clientID}:${++suffix}`);
      // Everything observed (losing entries too) is a causal predecessor: the new write supersedes it by
      // deleting it. Yjs deletes only the items this copy has, so a concurrent write nobody here has seen
      // survives and is ordered against this one by counter; a field holds only its concurrent heads.
      for (const e of entries) if (e.identity && e.identity.w !== destination) fields.delete(e.identity.w);
      fields.set(destination, { v: v.slice(0, MAX_FIELD), t: t.toString(), seen: {} });
    }
  });
}

/** Remove an element: its record and fields under every name it has had. Its identity stays used. */
export function removeElement(project: Y.Doc, key: string) {
  const res = elementResolver(project);
  const canon = (k: string) => res.byId(k)?.id ?? k;
  const target = canon(key);
  const map = project.getMap<unknown>('elements');
  const fields = project.getMap<unknown>(ELEMENT_FIELDS_MAP);
  project.transact(() => {
    // the identity stays used for good (projects from before allocations were kept record it now),
    // with the name it had, so its detached tags and pages can still say what it was
    const was = res.all[target];
    project.getMap(ELEMENT_ALLOCATIONS_MAP).set(target, was ? { name: was.name, category: was.category } : true);
    for (const k of [...map.keys()]) if (k === key || canon(k) === target) map.delete(k);
    for (const k of [...fields.keys()]) {
      const p = parseFieldKey(k);
      if (p && (p.key === key || canon(p.key) === target)) fields.delete(k);
    }
  });
}

/** Compatibility name for a rename: only the timestamped name field changes. */
export function moveElement(project: Y.Doc, from: string, to: { key: string; name: string; category: string }) {
  patchElement(project, from, { name: from.slice(from.indexOf(':') + 1), category: to.category }, { name: to.name });
}

/** Compatibility entry point: creation no longer removes historical resolution. */
export function freeElementName(_project: Y.Doc, _key: string) {}

/** Node id of an entity in the relationship graph (and in backlinks). */
export function entityNodeId(category: string, name: string): string {
  const c = categoryOf(category);
  if (c === 'cast') return `character:${canonicalName(name)}`;
  if (c === 'locations') return `location:${canonicalName(name)}`;
  return `element:${elementKey(c, name)}`;
}

/**
 * Make sure a tagged element has its record: cast become characters, locations
 * become locations, everything else an entry in the elements list. Existing
 * records are never overwritten. Returns the entity's node id.
 */
export function ensureEntity(project: Y.Doc, category: string, rawName: string): string | null {
  const c = categoryOf(category);
  const name = elementName(c, rawName).slice(0, MAX_ELEMENT_NAME);
  if (!name) return null;
  let elementId: string | undefined;
  project.transact(() => {
    if (c === 'cast' || c === 'locations') {
      const kind = c === 'cast' ? 'character' : 'location';
      const map = project.getMap<NamedRecord>(c === 'cast' ? 'characters' : 'locations');
      const canon = canonicalName(name);
      // tagging it by hand overrides an earlier "don't add this automatically"
      const ignored = project.getMap<boolean>('detectionIgnored');
      if (ignored.has(`${kind}:${canon}`)) ignored.delete(`${kind}:${canon}`);
      if (![...map.values()].some((r) => !!r && typeof r.name === 'string' && canonicalName(r.name) === canon)) {
        const id = `auto-${kind}:${canon}`;
        map.set(id, { id, name: canon });
      }
    } else {
      const map = project.getMap<ElementRecord>('elements');
      const key = elementKey(c, name);
      elementId = createElement(project, c, name);
    }
  }, 'breakdown');
  return elementId ? `element:${elementId}` : entityNodeId(c, name);
}

/** Every script's scene records, for backups (notes as text, not as markers). */
export function readAllSceneRecords(project: Y.Doc): Record<string, Record<string, SceneRecord>> {
  const docs = new Set<string>();
  project.getMap<unknown>(BREAKDOWN_MAP).forEach((_, k) => {
    const p = parseKey(k);
    if (p) docs.add(p.docId);
  });
  const out: Record<string, Record<string, SceneRecord>> = Object.create(null);
  for (const d of docs) out[d] = readSceneRecords(project, d);
  return out;
}

/** Resolve tag labels from project records without changing the script document. */
export function scriptWithElementNames(project: Y.Doc, doc: import('../../model.js').ScriptDoc): import('../../model.js').ScriptDoc {
  if (!doc.meta.tags?.length) return doc;
  const res = elementResolver(project);
  return { ...doc, meta: { ...doc.meta, tags: doc.meta.tags.map(t => {
    const r = tagRecord(res, t);
    return r ? { ...t, name: r.name } : t;
  }) } };
}

/** The element a tag names: by its identity, or by its name when it has none. */
export function tagRecord(res: ElementResolver, tag: { elementId?: string; category?: string; name: string }): ElementRecord | undefined {
  return elementRefOf(res, { elementId: tag.elementId, key: elementKey(categoryOf(tag.category), tag.name) }).record;
}
