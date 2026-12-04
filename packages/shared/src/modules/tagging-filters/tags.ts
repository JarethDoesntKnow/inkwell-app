import type * as Y from 'yjs';
import type { TagDef } from '../../model.js';
import { toYValue } from '../../kernel/document/yValue.js';

type ResolveTag = (tag: TagDef, entries: [string, unknown][]) => TagDef;

export const TAG_KEY = 'tag:';
type StoredTag = TagDef & { n?: number };
const isTag = (v: unknown): v is StoredTag => !!v && typeof v === 'object' && typeof (v as TagDef).id === 'string' && !!(v as TagDef).id && typeof (v as TagDef).name === 'string';
/** A tag definition with only well-typed fields: whatever a client wrote, readers get strings where they expect them. */
const plainTag = (t: StoredTag): TagDef => {
  const out: TagDef = { id: t.id, name: t.name.slice(0, 200), color: typeof t.color === 'string' ? t.color.slice(0, 40) : '#8b949e' };
  if (typeof t.category === 'string' && t.category) out.category = t.category.slice(0, 60);
  if (t.element === true) out.element = true;
  if (typeof t.elementId === 'string') out.elementId = t.elementId;
  return out;
};

/** Tag definitions: one meta key per tag, plus the older single `tags` list. */
function readTags(ydoc: Y.Doc, resolve: ResolveTag): TagDef[] {
  const m = ydoc.getMap<unknown>('meta');
  const byId = new Map<string, { t: TagDef; n: number }>();
  const legacy = m.get('tags');
  if (Array.isArray(legacy)) legacy.forEach((t, i) => isTag(t) && byId.set(t.id, { t: plainTag(t), n: i - 1e15 }));
  m.forEach((v, k) => {
    if (k.startsWith(TAG_KEY) && isTag(v)) byId.set(v.id, { t: plainTag(v), n: typeof v.n === 'number' ? v.n : 0 });
  });
  // element tags made under an element's old name (by someone who had not seen the rename) take its new name
  const entries: [string, unknown][] = [];
  m.forEach((v, k) => {
    entries.push([k, v]);
  });
  return [...byId.values()]
    .sort((a, b) => a.n - b.n || a.t.id.localeCompare(b.t.id))
    .map(x => resolve(x.t, entries));
}

/** Move an older single `tags` list into one key per tag (keeps its order). */
function migrateTags(m: Y.Map<unknown>) {
  const legacy = m.get('tags');
  if (legacy === undefined) return;
  if (Array.isArray(legacy)) legacy.forEach((t, i) => isTag(t) && !m.has(TAG_KEY + t.id) && m.set(TAG_KEY + t.id, toYValue({ ...plainTag(t), n: i - 1e15 })));
  m.delete('tags');
}

/** Add or change one tag definition. Others are untouched, so concurrent tagging merges. */
export function setTagDef(ydoc: Y.Doc, def: TagDef, origin?: unknown) {
  const m = ydoc.getMap<unknown>('meta');
  ydoc.transact(() => {
    migrateTags(m);
    const cur = m.get(TAG_KEY + def.id);
    const n = isTag(cur) && typeof cur.n === 'number' ? cur.n : Date.now();
    m.set(TAG_KEY + def.id, toYValue({ ...plainTag(def as StoredTag), n }));
  }, origin);
}

export function removeTagDef(ydoc: Y.Doc, id: string, origin?: unknown) {
  const m = ydoc.getMap<unknown>('meta');
  ydoc.transact(() => {
    migrateTags(m);
    m.delete(TAG_KEY + id);
  }, origin);
}

/** Make the stored tags exactly `tags` (only what differs is written). */
export function writeTags(m: Y.Map<unknown>, tags: TagDef[]) {
  migrateTags(m);
  const want = new Map(tags.filter(isTag).map((t, i) => [t.id, { t, i }]));
  m.forEach((_, k) => {
    if (k.startsWith(TAG_KEY) && !want.has(k.slice(TAG_KEY.length))) m.delete(k);
  });
  for (const { t, i } of want.values()) {
    const cur = m.get(TAG_KEY + t.id);
    const n = isTag(cur) && typeof cur.n === 'number' ? cur.n : i;
    if (isTag(cur) && JSON.stringify(plainTag(cur)) === JSON.stringify(toYValue(plainTag(t as StoredTag)))) continue;
    m.set(TAG_KEY + t.id, toYValue({ ...plainTag(t as StoredTag), n }));
  }
}

export function createTagCodec(resolve: ResolveTag) {
  return {
    field: 'tags' as const,
    ownsKey: (key: string) => key.startsWith(TAG_KEY),
    read: (doc: Y.Doc) => readTags(doc, resolve),
    write: writeTags,
  };
}
