/**
 * Production breakdown: per-scene breakdown sheets and element lists built
 * from tagger tags (props, wardrobe, vehicles…) plus the speaking cast that
 * is detected automatically from character cues.
 */
import { type Line, type ScriptDoc, type TagDef, characterName, lineText } from '../../model.js';
import { paginate, type Layout } from '../pagination/index.js';
import { eighthsLabel, isActiveScene, sceneList, type SceneInfo } from '../pagination/index.js';
import { xmlEscape } from '../../kernel/text/xml.js';
import { csvCell } from '../../kernel/text/csv.js';

export interface BreakdownCategory {
  id: string;
  label: string;
  color: string;
}

/** Standard breakdown-sheet categories with their customary colour coding. */
export const BREAKDOWN_CATEGORIES: BreakdownCategory[] = [
  { id: 'cast', label: 'Cast', color: '#e5534b' },
  { id: 'extras', label: 'Background / Extras', color: '#3fb950' },
  { id: 'stunts', label: 'Stunts', color: '#f0883e' },
  { id: 'vehicles', label: 'Vehicles', color: '#db61a2' },
  { id: 'props', label: 'Props', color: '#a371f7' },
  { id: 'wardrobe', label: 'Wardrobe', color: '#39c5cf' },
  { id: 'makeup', label: 'Makeup / Hair', color: '#f778ba' },
  { id: 'setdressing', label: 'Set Dressing', color: '#b08800' },
  { id: 'sfx', label: 'Special Effects', color: '#58a6ff' },
  { id: 'vfx', label: 'Visual Effects', color: '#79c0ff' },
  { id: 'sound', label: 'Sound', color: '#a5682a' },
  { id: 'music', label: 'Music', color: '#8b5a2b' },
  { id: 'animals', label: 'Animals', color: '#d29922' },
  { id: 'equipment', label: 'Special Equipment', color: '#8b949e' },
  { id: 'greenery', label: 'Greenery', color: '#2ea043' },
  { id: 'locations', label: 'Locations', color: '#57ab5a' },
  { id: 'other', label: 'Miscellaneous', color: '#6e7681' },
];

const ALIASES: Record<string, string> = {
  cast: 'cast',
  extras: 'extras',
  background: 'extras',
  atmosphere: 'extras',
  stunts: 'stunts',
  vehicles: 'vehicles',
  props: 'props',
  prop: 'props',
  wardrobe: 'wardrobe',
  costume: 'wardrobe',
  makeup: 'makeup',
  hair: 'makeup',
  'set dressing': 'setdressing',
  setdressing: 'setdressing',
  sfx: 'sfx',
  'special effects': 'sfx',
  vfx: 'vfx',
  'visual effects': 'vfx',
  sound: 'sound',
  music: 'music',
  animals: 'animals',
  equipment: 'equipment',
  'special equipment': 'equipment',
  greenery: 'greenery',
  locations: 'locations',
  location: 'locations',
  set: 'locations',
  sets: 'locations',
  extra: 'extras',
  vehicle: 'vehicles',
  stunt: 'stunts',
  animal: 'animals',
  'makeup / hair': 'makeup',
  'makeup/hair': 'makeup',
  other: 'other',
  misc: 'other',
  miscellaneous: 'other',
};

/** Map a tag's free-form category to a breakdown category id. */
export function categoryOf(category?: string): string {
  if (!category) return 'other';
  const k = category.trim().toLowerCase();
  // own keys only: a category such as "constructor" must not reach Object.prototype
  return (Object.hasOwn(ALIASES, k) ? ALIASES[k] : undefined) || BREAKDOWN_CATEGORIES.find((c) => c.id === k || c.label.toLowerCase() === k)?.id || 'other';
}

export function categoryLabel(id: string): string {
  return BREAKDOWN_CATEGORIES.find((c) => c.id === id)?.label || id;
}

/** Explicit identities never use the legacy name index. */
export function breakdownRecord<T extends { id?: string }>(details: Record<string, T>, item: { key: string; elementId?: string }): T | undefined {
  return item.elementId ? Object.values(details).find(r => r.id === item.elementId) : details[item.key];
}

export interface BreakdownItem {
  elementId?: string;
  /** Stable key: `${category}:${name lower-case}` (matches the elements database). */
  key: string;
  name: string;
  category: string;
  tagId?: string;
  /** Times it is tagged/mentioned in the scene's text (0 when it was only added by hand). */
  count: number;
  /** Speaking (has dialogue) vs. only tagged, for cast. */
  speaking?: boolean;
  /** Added to the scene by hand on its breakdown sheet (not only tagged in the text). */
  manual?: boolean;
}

/** An element added to a scene's breakdown by hand, without tagging any text. */
export interface ManualItem {
  elementId?: string;
  category: string;
  name: string;
}

export interface BreakdownOptions {
  /** Hand-added elements per scene id. */
  manual?: Record<string, ManualItem[]>;
  /** Breakdown notes per scene id. */
  notes?: Record<string, string>;
}

export interface SceneBreakdown {
  scene: SceneInfo;
  items: Record<string, BreakdownItem[]>;
  /** Notes written on the scene's breakdown sheet. */
  notes?: string;
}

export interface ElementSummary {
  elementId?: string;
  key: string;
  name: string;
  category: string;
  tagId?: string;
  scenes: string[];
  sceneIds: string[];
  eighths: number;
  occurrences: number;
  firstPage: string;
}

export interface Breakdown {
  scenes: SceneBreakdown[];
  elements: ElementSummary[];
  categories: BreakdownCategory[];
}

export function elementKey(category: string, name: string): string {
  return `${category}:${name.trim().toLowerCase()}`;
}

/** Group a line's tagged runs into contiguous tagged phrases (tag id → text). */
function taggedPhrases(l: Line): { tagId: string; text: string }[] {
  const out: { tagId: string; text: string }[] = [];
  const open = new Map<string, { tagId: string; text: string }>();
  for (const r of l.runs) {
    if (r.del) continue;
    const tags = new Set(r.tags || []);
    for (const [id, p] of open)
      if (!tags.has(id)) {
        out.push(p);
        open.delete(id);
      }
    for (const id of tags) {
      const p = open.get(id);
      if (p) p.text += r.text;
      else open.set(id, { tagId: id, text: r.text });
    }
  }
  out.push(...open.values());
  return out.map((p) => ({ ...p, text: p.text.trim() }));
}

/** The element a tag stands for: its breakdown category and name. */
export function tagElement(def: TagDef, taggedText: string): { category: string; name: string } {
  const category = categoryOf(def.category);
  // cast and locations are named like their records (upper case)
  if (category === 'cast') return { category, name: def.element ? characterName(def.name) || def.name.toUpperCase() : characterName(taggedText) || def.name };
  if (category === 'locations') return { category, name: def.name.trim().replace(/\s+/g, ' ').toUpperCase() };
  return { category, name: def.name };
}

/** Display form of an element name within its category. */
export function elementName(category: string, name: string): string {
  const n = name.trim().replace(/\s+/g, ' ');
  return category === 'cast' || category === 'locations' ? n.toUpperCase() : n;
}

/**
 * Breakdown items of every scene, keyed by scene id (the heading line's id):
 * the speaking cast from character cues, everything tagged in the text, and
 * the elements added by hand. Needs no pagination, so the relationship graph
 * and backlinks use it too.
 */
export function sceneItems(doc: ScriptDoc, opts: BreakdownOptions = {}): Map<string, Record<string, BreakdownItem[]>> {
  const tags = new Map((doc.meta.tags || []).map((t) => [t.id, t]));
  const out = new Map<string, Record<string, BreakdownItem[]>>();
  let cur: Record<string, BreakdownItem[]> | null = null;
  const add = (items: Record<string, BreakdownItem[]>, category: string, name: string, how: { elementId?: string; tagId?: string; speaking?: boolean; manual?: boolean }) => {
    const key = elementKey(category, name);
    const list = (items[category] ||= []);
    let ex = list.find((x) => x.key === key && (!x.elementId || !how.elementId || x.elementId === how.elementId));
    if (!ex) list.push((ex = { key, name, category, count: 0, ...(how.elementId ? { elementId: how.elementId } : {}) }));
    if (how.elementId) ex.elementId = how.elementId;
    if (how.manual) ex.manual = true;
    else ex.count++;
    if (how.tagId && !ex.tagId) ex.tagId = how.tagId;
    if (how.speaking) ex.speaking = true;
  };
  const visit = (l: Line) => {
    if (!cur) return;
    if (l.type === 'character') {
      const n = characterName(lineText(l));
      if (n) add(cur, 'cast', n, { speaking: true });
    }
    for (const p of taggedPhrases(l)) {
      const def = tags.get(p.tagId);
      if (!def) continue;
      const e = tagElement(def, p.text);
      if (e.name) add(cur, e.category, e.name, { tagId: def.id, elementId: def.elementId });
    }
  };
  for (const b of doc.blocks) {
    if (b.kind === 'line') {
      if (b.type === 'scene') out.set(b.id, (cur = {}));
      visit(b);
    } else for (const col of b.columns) for (const l of col) visit(l);
  }
  for (const [sceneId, list] of Object.entries(opts.manual || {})) {
    const items = out.get(sceneId);
    if (!items) continue;
    for (const m of list) {
      const category = categoryOf(m.category);
      const name = elementName(category, m.name || '');
      if (name) add(items, category, name, { manual: true, elementId: m.elementId });
    }
  }
  for (const items of out.values()) for (const k of Object.keys(items)) items[k].sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

export function computeBreakdown(doc: ScriptDoc, layout: Layout = paginate(doc), opts: BreakdownOptions = {}): Breakdown {
  const scenes = sceneList(doc, layout);
  const all = sceneItems(doc, opts);
  const result: SceneBreakdown[] = scenes.map((scene) => ({ scene, items: all.get(scene.id) || {}, ...(opts.notes && Object.hasOwn(opts.notes, scene.id) && opts.notes[scene.id]?.trim() ? { notes: opts.notes[scene.id].trim() } : {}) }));
  // element summaries: what the shoot needs, so omitted scenes and scenes cut in a
  // revision do not count (their sheets keep their items in case they come back)
  const map = new Map<string, ElementSummary>();
  for (const sb of result) {
    if (!isActiveScene(sb.scene)) continue;
    for (const [cat, items] of Object.entries(sb.items)) {
      for (const it of items) {
        let e = map.get(it.elementId || it.key) || [...map.values()].find(e => e.key === it.key && (!e.elementId || !it.elementId));
        if (!e) {
          e = { key: it.key, name: it.name, category: cat, tagId: it.tagId, ...(it.elementId ? { elementId: it.elementId } : {}), scenes: [], sceneIds: [], eighths: 0, occurrences: 0, firstPage: sb.scene.page };
          map.set(it.elementId || it.key, e);
        }
        if (it.elementId) e.elementId = it.elementId;
        e.scenes.push(sb.scene.number);
        e.sceneIds.push(sb.scene.id);
        e.eighths += sb.scene.eighths;
        e.occurrences += it.count;
      }
    }
  }
  const order = new Map(BREAKDOWN_CATEGORIES.map((c, i) => [c.id, i]));
  const elements = [...map.values()].sort((a, b) => (order.get(a.category) ?? 99) - (order.get(b.category) ?? 99) || b.scenes.length - a.scenes.length || a.name.localeCompare(b.name));
  const used = new Set(elements.map((e) => e.category));
  return { scenes: result, elements, categories: BREAKDOWN_CATEGORIES.filter((c) => used.has(c.id)) };
}

// ---------------------------------------------------------------------------
// Exports

const csv = csvCell;

/** One row per scene, one column per breakdown category. */
export function writeBreakdownCsv(doc: ScriptDoc, b: Breakdown = computeBreakdown(doc)): string {
  const cats = BREAKDOWN_CATEGORIES.filter((c) => b.categories.some((x) => x.id === c.id) || c.id === 'cast');
  // the notes column only appears once a sheet has notes
  const notes = b.scenes.some((s) => s.notes && !s.scene.omitted && !s.scene.cut);
  const head = ['Scene', 'Int/Ext', 'Location', 'Time', 'Page', 'Length', 'Synopsis', ...cats.map((c) => c.label), ...(notes ? ['Notes'] : [])];
  const rows = [head.map(csv).join(',')];
  // the same scenes as the printable and shared sheets
  for (const s of b.scenes) {
    if (s.scene.omitted || s.scene.cut) continue;
    const sc = s.scene;
    rows.push([sc.number, sc.intExt, sc.location, sc.time, sc.page, sc.lengthLabel, sc.synopsis, ...cats.map((c) => (s.items[c.id] || []).map((i) => i.name).join('; ')), ...(notes ? [s.notes || ''] : [])].map(csv).join(','));
  }
  return rows.join('\n') + '\n';
}

export interface ElementDetails {
  id?: string;
  notes?: string;
  status?: string;
  source?: string;
  department?: string;
}

/** Element list (props, wardrobe…): name, category, scenes, pages, plus database notes. */
export function writeElementsCsv(doc: ScriptDoc, details: Record<string, ElementDetails> = {}, b: Breakdown = computeBreakdown(doc)): string {
  const rows = [['Category', 'Element', 'Scenes', 'Scene count', 'Pages', 'First page', 'Status', 'Source', 'Department', 'Notes'].join(',')];
  for (const e of b.elements) {
    const d = breakdownRecord(details, e) || {};
    rows.push([categoryLabel(e.category), e.name, e.scenes.join(' '), e.scenes.length, eighthsLabel(e.eighths), e.firstPage, d.status, d.source, d.department, d.notes].map(csv).join(','));
  }
  return rows.join('\n') + '\n';
}

/** Printable breakdown sheets: one page per scene, colour-coded category boxes. */
export function writeBreakdownHtml(doc: ScriptDoc, details: Record<string, ElementDetails> = {}, b: Breakdown = computeBreakdown(doc)): string {
  const title = doc.meta.titlePage?.title || 'Untitled';
  const esc = (s: string) => xmlEscape(s);
  const sheets = b.scenes
    // the same scenes the shared view shows: none that is omitted or cut in a revision
    .filter((s) => !s.scene.omitted && !s.scene.cut)
    .map((s) => {
      const sc = s.scene;
      const boxes = BREAKDOWN_CATEGORIES.filter((c) => (s.items[c.id] || []).length || ['cast', 'extras', 'props', 'wardrobe'].includes(c.id))
        .map((c) => {
          const items = s.items[c.id] || [];
          return `<section class="box" style="--c:${c.color}"><h3>${esc(c.label)}</h3><ul>${items.map((i) => `<li>${esc(i.name)}${i.count > 1 ? ` <small>×${i.count}</small>` : ''}${breakdownRecord(details, i)?.notes ? `<br><small>${esc(breakdownRecord(details, i)!.notes!)}</small>` : ''}</li>`).join('') || '<li class="none">—</li>'}</ul></section>`;
        })
        .join('');
      return `<article class="sheet">
<header><div><strong>${esc(title)}</strong><br>Breakdown sheet</div><div class="num">Scene ${esc(sc.number)}</div></header>
<table class="meta"><tr><th>Int/Ext</th><td>${esc(sc.intExt || '–')}</td><th>Location</th><td>${esc(sc.location || sc.heading)}</td></tr>
<tr><th>Time</th><td>${esc(sc.time || '–')}</td><th>Page</th><td>${esc(sc.page)} · ${esc(sc.lengthLabel)} pg</td></tr>
<tr><th>Synopsis</th><td colspan="3">${esc(sc.synopsis || '')}</td></tr></table>
<div class="boxes">${boxes}</div>${s.notes ? `
<section class="notes"><h3>Notes</h3><p>${esc(s.notes).replace(/\n/g, '<br>')}</p></section>` : ''}
</article>`;
    })
    .join('\n');
  return `<!doctype html><html lang="${esc(doc.meta.lang || 'en')}"><head><meta charset="utf-8"><title>${esc(title)} – Breakdown</title>
<style>
body{font:11pt/1.35 -apple-system,Segoe UI,Arial,sans-serif;color:#111;background:#eee;margin:0}
.sheet{background:#fff;width:8.5in;min-height:11in;margin:20px auto;padding:.6in;box-sizing:border-box;page-break-after:always}
header{display:flex;justify-content:space-between;border-bottom:2px solid #111;padding-bottom:8px;margin-bottom:10px}
.num{font-size:22pt;font-weight:700}
table.meta{width:100%;border-collapse:collapse;margin-bottom:12px}table.meta th{text-align:left;width:14%;color:#555;font-weight:600}table.meta td,table.meta th{border:1px solid #ccc;padding:4px 6px}
.boxes{display:grid;grid-template-columns:1fr 1fr;gap:10px}.box{border:1px solid #bbb;border-top:6px solid var(--c);padding:6px 10px;break-inside:avoid}
.notes{margin-top:12px;border:1px solid #bbb;padding:6px 10px}.notes p{margin:0}
.box h3,.notes h3{margin:0 0 4px;font-size:10pt;text-transform:uppercase;letter-spacing:.04em}.box ul{margin:0;padding-left:16px}.none{list-style:none;color:#999;margin-left:-16px}
@media print{body{background:#fff}.sheet{margin:0}}
</style></head><body>
${sheets}
</body></html>
`;
}
