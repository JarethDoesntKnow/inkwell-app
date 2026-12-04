/**
 * Breakdown data that lives in the project document (elements added by hand,
 * sheet notes, element records) travels with a script exported as Inkwell
 * JSON or Final Draft, and comes back when that file is imported.
 *
 * Scene ids do not survive every format (Final Draft import makes new ones),
 * so scenes are matched by their position among the script's scene headings.
 */
import type * as Y from 'yjs';
import type { SceneSnapshot } from './sceneRefs.js';
import type { ScriptDoc } from '../../model.js';
import { categoryOf, computeBreakdown, elementKey, elementName, type ManualItem } from './breakdown.js';
import { scriptWithElementNames, tagRecord, elementResolver, allocateElement, newElementIdentity, newElementOrigin, createElement, MAX_ELEMENT_NAME, MAX_ELEMENT_ID, MAX_NOTE_STORED, ELEMENT_FORMER_NAMES_MAP, REMOVED_ORIGINS_MAP, IMPORTED_SCENE_IDS_MAP, IMPORTED_SCENE_DATA_MAP, addManualItem, patchElement, readSceneRecords, setSceneSnapshot, moveSceneRecord, removeManualItem, setSceneNotes, type ElementRecord } from './breakdownStore.js';
import { canonicalName } from '@inkwell/shared/kernel';
import type { TagDef } from '../../model.js';
import { characterNames, locationNames } from '../../kernel/document/queries.js';

export interface PortableScene {
  /** When the sheet was last reviewed against the script. */
  snapshot?: SceneSnapshot;
  /** Position of the scene among the script's scene headings, from 0. */
  scene: number;
  sceneId?: string;
  items?: ManualItem[];
  notes?: string;
}

// Typed compatibility for legacy JSON and FDX callers.
declare module '../../model.js' {
  interface ScriptMeta {
    production?: PortableProduction;
  }
}

export interface PortableProduction {
  version: 1;
  scenes: PortableScene[];
  /**
   * Records of the elements this script uses (status, source, department,
   * notes), keyed by current name. Each carries its identity (`id`, what
   * tags and items point at) and `origin`; files from before identities have
   * neither and are matched by name.
   */
  elements?: Record<string, ElementRecord>;
  /** Names those elements had before (`id` is the element's identity in this file). */
  formerNames?: PortableFormerName[];
  /** Records of the characters and locations this script uses (actor, notes, address…). */
  characters?: EntityRecord[];
  locations?: EntityRecord[];
  /** Sheets of scenes deleted from the script, kept until someone moves or discards them. */
  removed?: PortableRemoved[];
}

export interface PortableFormerName {
  id: string;
  key: string;
  t: number;
}

/** The sheet of a scene no longer in the script. */
export interface PortableRemoved {
  sceneId?: string;
  snapshot?: SceneSnapshot;
  items?: ManualItem[];
  notes?: string;
}

/** A character or location record: an id, a name, and text fields. */
export type EntityRecord = { id: string; name: string } & Record<string, string>;

const MAX_FIELD = 20000;

/** Scene heading line ids in document order. */
export function sceneIdsInOrder(doc: ScriptDoc): string[] {
  return doc.blocks.flatMap((b) => (b.kind === 'line' && b.type === 'scene' ? [b.id] : []));
}

/** What of a script's breakdown is kept outside its text, ready to be written into an export. Null when there is nothing. */
export function collectProduction(project: Y.Doc, docId: string, doc: ScriptDoc): PortableProduction | null {
  const records = readSceneRecords(project, docId);
  const res = elementResolver(project);
  const scenes: PortableScene[] = [];
  // identities of the elements the script uses: tagged ones and those added by hand
  const used = new Set<string>();
  // tag names are projected from the records (current names are unique), so a name finds its element
  const named = scriptWithElementNames(project, doc);
  for (const sb of computeBreakdown(named).scenes)
    for (const i of Object.values(sb.items).flat()) {
      const tag = named.meta.tags?.find(t => t.id === i.tagId);
      const r = tag ? tagRecord(res, tag) : res.byName(i.key);
      if (r?.id) used.add(r.id);
    }
  // items say which element they are, so a name reused since cannot take their place
  const items = (list: ManualItem[]) =>
    list.map((i) => {
      const id = i.elementId || res.byName(elementKey(i.category, i.name))?.id;
      if (id) used.add(id);
      return { category: i.category, name: i.name, ...(id ? { elementId: id } : {}) };
    });
  const ids = sceneIdsInOrder(doc);
  ids.forEach((id, scene) => {
    const r = Object.hasOwn(records, id) ? records[id] : undefined;
    if (!r || (!r.items.length && !r.notes.trim() && !r.snapshot)) return;
    scenes.push({ scene, sceneId: id, ...(r.snapshot ? { snapshot: r.snapshot } : {}), ...(r.items.length ? { items: items(r.items) } : {}), ...(r.notes.trim() ? { notes: r.notes } : {}) });
  });
  // sheets of deleted scenes travel too, so a restored copy can still recover them
  const live = new Set(ids);
  const removed: PortableRemoved[] = [];
  for (const [id, r] of Object.entries(records)) {
    if (live.has(id) || (!r.items.length && !r.notes.trim() && !r.snapshot)) continue;
    removed.push({ sceneId: removedOrigin(project, docId, id), ...(r.snapshot ? { snapshot: r.snapshot } : {}), ...(r.items.length ? { items: items(r.items) } : {}), ...(r.notes.trim() ? { notes: r.notes } : {}) });
  }
  // keyed by current name (older readers expect that), with the identity inside
  const elements: Record<string, ElementRecord> = {};
  for (const id of used) {
    const rec = Object.hasOwn(res.all, id) ? res.all[id] : undefined;
    if (rec) elements[elementKey(rec.category, rec.name)] = { ...rec, id };
  }
  const formerNames: PortableFormerName[] = [];
  project.getMap<unknown>(ELEMENT_FORMER_NAMES_MAP).forEach((v) => {
    const f = formerName(v);
    if (f && used.has(f.id) && Object.hasOwn(res.all, f.id) && formerNames.length < MAX_FORMER_NAMES) formerNames.push(f);
  });
  // characters and locations the script uses: spoken or tagged characters, scene locations, tagged locations
  const b = computeBreakdown(named);
  // spoken or in a heading, tagged, or added to a sheet by hand
  const manual = Object.values(records).flatMap((r) => r.items);
  const usedNames = (kind: 'cast' | 'locations', fromText: string[]) => new Set([...fromText, ...b.elements.filter((e) => e.category === kind).map((e) => e.name), ...manual.filter((i) => i.category === kind).map((i) => i.name)].map(canonicalName));
  const pick = (mapName: 'characters' | 'locations', names: Set<string>) => {
    const out: EntityRecord[] = [];
    project.getMap<unknown>(mapName).forEach((v) => {
      const r = cleanEntity(v);
      if (r && names.has(canonicalName(r.name))) out.push(r);
    });
    return out;
  };
  const characters = pick('characters', usedNames('cast', characterNames(doc)));
  const locations = pick('locations', usedNames('locations', locationNames(doc)));
  if (!scenes.length && !removed.length && !Object.keys(elements).length && !characters.length && !locations.length) return null;
  return { version: 1, scenes, ...(removed.length ? { removed } : {}), ...(Object.keys(elements).length ? { elements } : {}), ...(formerNames.length ? { formerNames } : {}), ...(characters.length ? { characters } : {}), ...(locations.length ? { locations } : {}) };
}

const MAX_FORMER_NAMES = 20000;

/** A well-formed former-name entry, or null. */
function formerName(v: unknown): PortableFormerName | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id || typeof r.key !== 'string' || !r.key || typeof r.t !== 'number' || !Number.isFinite(r.t)) return null;
  return { id: r.id.slice(0, MAX_ELEMENT_ID), key: r.key.slice(0, MAX_ELEMENT_NAME + 60), t: r.t };
}

/** A character or location record with string fields only, or null. */
function cleanEntity(v: unknown): EntityRecord | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id || typeof r.name !== 'string' || !r.name.trim()) return null;
  const out: Record<string, string> = Object.create(null);
  for (const [k, x] of Object.entries(r).slice(0, 40)) if (typeof x === 'string' && k !== '__proto__' && k !== 'constructor') out[k.slice(0, 40)] = x.slice(0, MAX_FIELD);
  return { ...out, id: r.id.slice(0, 120), name: r.name.slice(0, MAX_ELEMENT_NAME) } as EntityRecord;
}

/** A copy of the script carrying its breakdown, for formats that can hold it. */
export function withProduction(doc: ScriptDoc, production: PortableProduction | null): ScriptDoc {
  if (!production) return doc;
  return { ...doc, meta: { ...doc.meta, production } };
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
const MAX_SCENES = 20000;
const MAX_ITEMS = 500;
const MAX_ELEMENTS = 20000;

/** Read the breakdown carried by an imported file; anything malformed is dropped. */
export function readProduction(value: unknown): PortableProduction | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as { scenes?: unknown; elements?: unknown; characters?: unknown; locations?: unknown; removed?: unknown; formerNames?: unknown };
  const identity = (x: unknown) => (typeof x === 'string' && x.trim() ? x.slice(0, MAX_ELEMENT_ID) : undefined);
  const snap = (x: unknown): SceneSnapshot | undefined => {
    if (!x || typeof x !== 'object') return undefined;
    const o = x as Record<string, unknown>;
    if (typeof o.number !== 'string' || typeof o.heading !== 'string' || typeof o.hash !== 'string') return undefined;
    return { number: o.number.slice(0, 20), heading: o.heading.slice(0, 500), hash: o.hash.slice(0, 100), ...(o.omitted === true ? { omitted: true } : {}) };
  };
  const itemsOf = (x: unknown): ManualItem[] =>
    (Array.isArray(x) ? x : []).slice(0, MAX_ITEMS).flatMap((i): ManualItem[] => {
      if (!i || typeof i !== 'object' || typeof i.name !== 'string' || typeof i.category !== 'string' || !i.name.trim()) return [];
      const elementId = identity(i.elementId);
      return [{ category: i.category, name: i.name.slice(0, MAX_ELEMENT_NAME), ...(elementId ? { elementId } : {}) }];
    });
  const scenes: PortableScene[] = [];
  for (const s of (Array.isArray(v.scenes) ? v.scenes : []).slice(0, MAX_SCENES)) {
    if (!s || typeof s !== 'object') continue;
    const o = s as { scene?: unknown; items?: unknown; notes?: unknown; snapshot?: unknown; sceneId?: unknown };
    if (typeof o.scene !== 'number' || !Number.isInteger(o.scene) || o.scene < 0) continue;
    const items = itemsOf(o.items);
    const notes = str(o.notes, MAX_NOTE_STORED);
    const snapshot = snap(o.snapshot);
    if (items.length || notes.trim() || snapshot) scenes.push({ scene: o.scene, ...(identity(o.sceneId) ? { sceneId: identity(o.sceneId) } : {}), ...(snapshot ? { snapshot } : {}), ...(items.length ? { items } : {}), ...(notes.trim() ? { notes } : {}) });
  }
  const elements: Record<string, ElementRecord> = {};
  if (v.elements && typeof v.elements === 'object' && !Array.isArray(v.elements)) {
    for (const rec of Object.values(v.elements as Record<string, unknown>).slice(0, MAX_ELEMENTS)) {
      if (!rec || typeof rec !== 'object') continue;
      const r = rec as Record<string, unknown>;
      const category = categoryOf(str(r.category, 60));
      const name = elementName(category, str(r.name, MAX_ELEMENT_NAME));
      if (!name) continue;
      const out: ElementRecord = { name, category };
      for (const f of ['notes', 'status', 'source', 'department'] as const) if (str(r[f], MAX_FIELD)) out[f] = str(r[f], MAX_FIELD);
      const id = identity(r.id);
      const origin = identity(r.origin);
      if (id) out.id = id;
      if (id && origin) out.origin = origin;
      // two records of one name are two elements only when they say which ones they are
      const key = id ? `${elementKey(category, name)}\u0000${id}` : elementKey(category, name);
      if (!Object.hasOwn(elements, key)) elements[key] = out;
    }
  }
  const entities = (x: unknown) => (Array.isArray(x) ? x.slice(0, MAX_ELEMENTS).flatMap((e) => cleanEntity(e) || []) : []);
  const characters = entities(v.characters);
  const locations = entities(v.locations);
  const removed = (Array.isArray(v.removed) ? v.removed : []).slice(0, MAX_SCENES).flatMap((x): PortableRemoved[] => {
    if (!x || typeof x !== 'object') return [];
    const o = x as Record<string, unknown>;
    const items = itemsOf(o.items);
    const notes = str(o.notes, MAX_NOTE_STORED);
    const snapshot = snap(o.snapshot);
    return items.length || notes.trim() || snapshot ? [{ ...(typeof o.sceneId === 'string' ? { sceneId: o.sceneId } : {}), ...(snapshot ? { snapshot } : {}), ...(items.length ? { items } : {}), ...(notes.trim() ? { notes } : {}) }] : [];
  });
  const ids = new Set(Object.values(elements).flatMap((e) => (e.id ? [e.id] : [])));
  const formerNames = (Array.isArray(v.formerNames) ? v.formerNames : []).slice(0, MAX_FORMER_NAMES).flatMap((x) => {
    const f = formerName(x);
    return f && ids.has(f.id) ? [f] : [];
  });
  if (!scenes.length && !removed.length && !Object.keys(elements).length && !characters.length && !locations.length) return null;
  return { version: 1, scenes, ...(removed.length ? { removed } : {}), ...(Object.keys(elements).length ? { elements } : {}), ...(formerNames.length ? { formerNames } : {}), ...(characters.length ? { characters } : {}), ...(locations.length ? { locations } : {}) };
}

/** Take the carried breakdown out of an imported script, so it is not stored in the script itself. */
export function takeProduction(doc: ScriptDoc): PortableProduction | null {
  const meta = doc.meta as ScriptDoc['meta'] & { production?: unknown };
  const p = readProduction(meta.production);
  delete meta.production;
  return p;
}

/**
 * Put an imported script's breakdown into the project: hand-added elements and
 * notes onto its scenes, and the element records the project does not have yet
 * (records already in the project win). Notes already on a scene are kept.
 *
 * Elements keep their identity where they can: one the project already has
 * (same origin, or the same name) is used as it is, a new one keeps the
 * file's identity unless the project has used it, then it gets a fresh one.
 * The script's tags are pointed at the same elements (`doc` is changed in
 * place), so store `doc` after calling this. Also call it with no carried
 * breakdown when the script's tags have identities.
 */
export function restoreProduction(project: Y.Doc, docId: string, doc: ScriptDoc, production: PortableProduction | null) {
  const ids = sceneIdsInOrder(doc);
  project.transact(() => {
    const remap = production ? importElements(project, production) : new Map<string, string>();
    retargetTags(project, doc.meta.tags, remap);
    if (!production) return;
    const res = elementResolver(project);
    const item = (i: ManualItem) => importedItem(res, i, remap);
    const before = readSceneRecords(project, docId);
    const imported = project.getMap<unknown>(IMPORTED_SCENE_DATA_MAP);
    const dataKey = (sceneId: string) => JSON.stringify([docId, sceneId]);
    // sheets made by an earlier import of the same file first move to the scenes they are now
    // (an FDX import gives scenes new ids), so what the target already has is read after the move
    for (const s of production.scenes) {
      const id = ids[s.scene];
      if (!id || !s.sceneId) continue;
      const origins = project.getMap<string>(IMPORTED_SCENE_IDS_MAP);
      const key = JSON.stringify([docId, s.sceneId]);
      const previous = origins.get(key) || s.sceneId;
      if (previous !== id && Object.hasOwn(before, previous)) moveSceneRecord(project, docId, previous, id, true);
      // what the file had for that sheet moves with it (even when people emptied the sheet)
      if (previous !== id && imported.has(dataKey(previous))) {
        imported.set(dataKey(id), imported.get(dataKey(previous)));
        imported.delete(dataKey(previous));
      }
      origins.set(key, id);
    }
    const existing = readSceneRecords(project, docId);
    for (const s of production.scenes) {
      const id = ids[s.scene];
      if (!id) continue;
      const file = sceneFingerprint(s), last = readFingerprint(imported.get(dataKey(id)));
      imported.set(dataKey(id), file);
      // the same content imported again: the sheet stays as people left it since
      if (last && sameFingerprint(file, last)) continue;
      // a newer file: only what changed in the file since that import comes in, so what people
      // removed since stays removed
      const had = Object.hasOwn(existing, id) ? existing[id] : undefined;
      const known = new Set(last?.i);
      for (const i of s.items || []) if (!known.has(itemPrint(i))) addManualItem(project, docId, id, item(i));
      if (s.notes?.trim() && !had?.notes.trim() && (!last || last.n !== file.n)) setSceneNotes(project, docId, id, s.notes);
      // the review state comes back too, unless the sheet already has its own
      if (s.snapshot && !had?.snapshot && (!last || last.r !== file.r)) setSceneSnapshot(project, docId, id, s.snapshot);
    }
    restoreRemoved(project, docId, ids, existing, production.removed, item);
    // characters and locations the project does not know yet (matched by name; the project's own records win)
    for (const [mapName, list] of [['characters', production.characters], ['locations', production.locations]] as const) {
      const target = project.getMap<unknown>(mapName);
      const known = new Set<string>();
      target.forEach((v) => {
        const r = cleanEntity(v);
        if (r) known.add(canonicalName(r.name));
      });
      for (const r of list || []) {
        if (known.has(canonicalName(r.name))) continue;
        known.add(canonicalName(r.name));
        // an id already used by another record gets a fresh one
        const id = target.has(r.id) ? `${r.id}-${Math.random().toString(36).slice(2, 8)}` : r.id;
        target.set(id, { ...r, id });
      }
    }
  });
}

const RECORD_FIELDS = ['notes', 'status', 'source', 'department'] as const;

/**
 * Bring the file's element records into the project. Returns, for each
 * identity in the file, the project element it became.
 */
function importElements(project: Y.Doc, production: PortableProduction): Map<string, string> {
  const remap = new Map<string, string>();
  const created = new Set<string>();
  for (const rec of Object.values(production.elements || {})) {
    const category = categoryOf(rec.category);
    const name = elementName(category, rec.name).slice(0, MAX_ELEMENT_NAME);
    if (!name) continue;
    const key = elementKey(category, name);
    const fields: Partial<ElementRecord> = {};
    for (const f of RECORD_FIELDS) if (typeof rec[f] === 'string' && rec[f]) fields[f] = rec[f];
    const res = elementResolver(project);
    if (!rec.id) {
      // older files name their elements: any name an element has had finds it, and its record wins
      if (res.byName(key)) continue;
      const id = createElement(project, category, name);
      if (Object.keys(fields).length) patchElement(project, id, { name, category }, fields);
      continue;
    }
    const same = sameElement(project, res, rec, key);
    if (same) {
      remap.set(rec.id, same);
      continue;
    }
    const id = newElementIdentity(project, rec.id);
    allocateElement(project, id, { name, category, ...fields, origin: rec.origin || newElementOrigin(project) });
    remap.set(rec.id, id);
    created.add(id);
  }
  // names the new elements had before, so older references to them still find them
  const former = project.getMap<unknown>(ELEMENT_FORMER_NAMES_MAP);
  for (const f of production.formerNames || []) {
    const id = remap.get(f.id);
    if (id && created.has(id)) former.set(`${id}|import|${f.key}`, { id, key: f.key, t: f.t });
  }
  return remap;
}

/** The project element an imported record is, if any: same origin, same identity and name, or same current name. */
function sameElement(project: Y.Doc, res: ReturnType<typeof elementResolver>, rec: ElementRecord, key: string): string | undefined {
  const all = Object.values(res.all);
  if (rec.origin) {
    const match = all.find((r) => r.origin === rec.origin);
    if (match) return match.id;
  }
  // records from before origins were kept: one identity with the name it has, or had
  const mine = rec.id && Object.hasOwn(res.all, rec.id) ? res.all[rec.id] : undefined;
  if (mine && (!rec.origin || !mine.origin)) {
    if (elementKey(mine.category, mine.name) === key) return mine.id;
    let had = false;
    project.getMap<unknown>(ELEMENT_FORMER_NAMES_MAP).forEach((v) => {
      const f = formerName(v);
      if (f && f.id === mine.id && f.key === key) had = true;
    });
    if (had) return mine.id;
  }
  // A deleted identity from this project must never resolve to its replacement.
  if (rec.id && project.getMap('elementAllocations').has(rec.id) && (rec.origin ? project.getMap('elementOrigins').get(rec.id) === rec.origin : !mine)) return undefined;
  // the project's element of that name is the one meant (its record wins)
  return all.find((r) => elementKey(r.category, r.name) === key)?.id;
}

/**
 * Point imported tags at the project's elements: through the identities the
 * file brought, or by name when the file did not carry the element (an
 * identity from another project could belong to a different element here).
 */
function retargetTags(project: Y.Doc, tags: TagDef[] | undefined, remap: Map<string, string>) {
  if (!tags?.length) return;
  const res = elementResolver(project);
  for (const t of tags) {
    if (!t.elementId) continue;
    const to = remap.get(t.elementId);
    const r = res.all[to || t.elementId];
    if (r?.id) {
      t.elementId = r.id;
      t.name = r.name;
    }
  }
}

/**
 * Put a script's sheets back to how they were in a backup: the hand-added
 * elements and notes of its scenes become exactly those of the backup (null:
 * the backup had none). Review snapshots are restored too; missing saved element records are recovered.
 */
export function replaceProduction(project: Y.Doc, docId: string, doc: ScriptDoc, production: PortableProduction | null) {
  const ids = sceneIdsInOrder(doc);
  const want = new Map((production?.scenes || []).flatMap((s) => (ids[s.scene] ? [[ids[s.scene], s] as const] : [])));
  project.transact(() => {
    const records = readSceneRecords(project, docId);
    const remap = production ? importElements(project, production) : new Map<string, string>();
    retargetTags(project, doc.meta.tags, remap);
    const item = (i: ManualItem) => importedItem(elementResolver(project), i, remap);
    for (const id of ids) {
      const s = want.get(id);
      setSceneSnapshot(project, docId, id, s?.snapshot || null);
      const r = Object.hasOwn(records, id) ? records[id] : undefined;
      const items = (s?.items || []).map(item);
      const keep = new Set(items.map(itemKey));
      for (const i of r?.items || []) if (!keep.has(itemKey(i))) removeManualItem(project, docId, id, itemKey(i));
      for (const i of items) addManualItem(project, docId, id, i);
      if ((r?.notes || '') !== (s?.notes || '')) setSceneNotes(project, docId, id, s?.notes || '');
    }
    // deleted scenes' sheets in the copy come back too (even if discarded since), as sheets to recover
    restoreRemoved(project, docId, ids, readSceneRecords(project, docId), production?.removed, item, true);
  });
}

/**
 * Bring deleted scenes' sheets back as sheets to recover (under ids no scene uses), skipping ones already there.
 * A recovery sheet is identified by its original scene alone, never by its notes or review snapshot, so restoring
 * (`replace`) updates it in place. Several sheets may share one original scene: each saved sheet takes the one with
 * the same snapshot first, then the next in reading order (the order `collectProduction` writes them).
 */
function restoreRemoved(project: Y.Doc, docId: string, ids: string[], existing: Record<string, { items: ManualItem[]; notes: string; snapshot?: SceneSnapshot }>, removed: PortableRemoved[] | undefined, item: (i: ManualItem) => ManualItem, replace = false) {
  const live = new Set(ids);
  const entries = removed || [];
  const byOrigin = new Map<string, string[]>();
  for (const id of Object.keys(existing)) {
    if (live.has(id)) continue;
    const origin = removedOrigin(project, docId, id);
    byOrigin.set(origin, [...(byOrigin.get(origin) || []), id]);
  }
  const review = (r: { snapshot?: SceneSnapshot }) => JSON.stringify([r.snapshot?.heading || '', r.snapshot?.number || '', r.snapshot?.hash || '']);
  const matches = new Map<PortableRemoved, string>();
  for (const sameReview of [true, false]) for (const r of entries) {
    const pool = r.sceneId ? byOrigin.get(r.sceneId) : undefined;
    if (matches.has(r) || !pool?.length) continue;
    const i = sameReview ? pool.findIndex(id => review(existing[id]) === review(r)) : 0;
    if (i >= 0) matches.set(r, pool.splice(i, 1)[0]);
  }
  const occupied = new Set([...ids, ...Object.keys(existing)]);
  for (const r of entries) {
    const match = matches.get(r);
    if (match && !replace) continue;
    let id = match || r.sceneId || 'removed-' + Math.random().toString(36).slice(2);
    if (!match) {
      while (occupied.has(id)) id = 'removed-' + Math.random().toString(36).slice(2);
    }
    occupied.add(id);
    project.getMap(REMOVED_ORIGINS_MAP).set(JSON.stringify([docId, id]), r.sceneId || id);
    if (match) {
      for (const i of existing[match].items) removeManualItem(project, docId, match, itemKey(i));
      if ((existing[match].notes || '') !== (r.notes || '')) setSceneNotes(project, docId, match, r.notes || '');
    }
    for (const i of r.items || []) addManualItem(project, docId, id, item(i));
    if (!match && r.notes?.trim()) setSceneNotes(project, docId, id, r.notes);
    if (r.snapshot || replace) setSceneSnapshot(project, docId, id, r.snapshot || null);
  }
}

/** How a sheet's item is addressed: its element's identity, or its name for older entries. */
const itemKey = (i: ManualItem) => i.elementId || elementKey(i.category, i.name);

/**
 * The project element an imported item belongs to: the one its identity
 * became (`remap`, for files from elsewhere), its own identity when the
 * file is this project's (no `remap`), else its name. With none it has no
 * identity, and adding it creates the element.
 */
function importedItem(res: ReturnType<typeof elementResolver>, item: ManualItem, remap?: Map<string, string>): ManualItem {
  const category = categoryOf(item.category);
  const via = item.elementId ? (remap ? remap.get(item.elementId) : item.elementId) : undefined;
  const record = item.elementId ? res.all[via || item.elementId] : res.byName(elementKey(category, elementName(category, item.name)));
  return { category: item.category, name: item.name, ...(record?.id || item.elementId ? { elementId: record?.id || via || item.elementId } : {}) };
}

/** A file scene's sheet content, by hash: its items (category and name), notes and review. */
type Fingerprint = { i: string[]; n: string; r: string };
function hash(text: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}
const itemPrint = (i: ManualItem) => hash(categoryOf(i.category) + '|' + canonicalName(elementName(categoryOf(i.category), String(i.name ?? ''))));
function sceneFingerprint(s: PortableScene): Fingerprint {
  const snap = s.snapshot ? JSON.stringify([s.snapshot.number ?? '', s.snapshot.heading ?? '', s.snapshot.hash ?? '']) : '';
  return { i: [...new Set((s.items || []).map(itemPrint))].sort(), n: hash((s.notes || '').trim()), r: snap ? hash(snap) : '' };
}
function readFingerprint(v: unknown): Fingerprint | null {
  if (!v || typeof v !== 'object') return null;
  const f = v as Partial<Fingerprint>;
  if (!Array.isArray(f.i) || typeof f.n !== 'string' || typeof f.r !== 'string') return null;
  return { i: f.i.filter((x): x is string => typeof x === 'string'), n: f.n, r: f.r };
}
const sameFingerprint = (a: Fingerprint, b: Fingerprint) => a.n === b.n && a.r === b.r && a.i.length === b.i.length && a.i.every((x, k) => x === b.i[k]);

/** A storage id may differ when imports carry two snapshots of the same scene id. */
function removedOrigin(project: Y.Doc, docId: string, sceneId: string): string {
  const value = project.getMap<unknown>(REMOVED_ORIGINS_MAP).get(JSON.stringify([docId, sceneId]));
  return typeof value === 'string' && value ? value : sceneId;
}
