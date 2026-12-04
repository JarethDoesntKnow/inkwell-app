import { rememberLineMapping, sourceLineMapping } from '../../kernel/document/lineMapping.js';
/**
 * Every imported script passes through here before it is stored. A file may
 * be damaged or hand-edited (an Inkwell JSON file is trusted structure), so:
 * - blocks, lines and runs get the shape the editor expects, or are dropped;
 * - line, block and tag ids are safe and unique: ids are used inside storage
 *   keys, CSS selectors and comma-separated file attributes, so an id that is
 *   empty, too long, repeated or holds other characters gets a fresh one (and
 *   everything pointing at it follows);
 * - tag definitions are well formed, and runs only point at defined tags.
 */
import { type Block, type ColumnsBlock, type Line, type ScriptDoc, type TagDef, type TextRun, emptyDoc, newId } from '../../model.js';
import { metadataFormat } from '../formatting/index.js';
import { cleanMeta, isObj, optNum, optStr } from '../../kernel/document/cleanMeta.js';
import type { CarriedAlias } from '../../kernel/document/carried.js';

export const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

const COLUMN_VARIANTS = new Set(['dual', 'av', 'multi']);

export function cleanImportedScript(input: unknown, opts: { genId?: () => string } = {}, carried: readonly CarriedAlias[] = []): ScriptDoc {
  const gen = opts.genId || (() => newId());
  const src = isObj(input) ? input : {};
  const base = emptyDoc('feature');
  const meta = cleanMeta(isObj(src.meta) ? src.meta : {}, base.meta, metadataFormat, carried);
  // line types the script's format knows; anything else reads as action
  const knownTypes = metadataFormat.elements(meta);
  const typeOf = (v: unknown) => (typeof v === 'string' && Object.hasOwn(knownTypes, v) ? v : 'action');

  // tags: well-formed definitions with safe, unique ids
  const tagIds = new Map<string, string>();
  const tags: TagDef[] = [];
  for (const t of Array.isArray(meta.tags) ? (meta.tags as unknown[]) : []) {
    if (!isObj(t) || typeof t.id !== 'string' || !t.id || tagIds.has(t.id)) continue;
    const id = SAFE_ID.test(t.id) && ![...tagIds.values()].includes(t.id) ? t.id : gen();
    tagIds.set(t.id, id);
    const def: TagDef = { id, name: optStr(t.name, 200) || 'Tag', color: optStr(t.color, 40) || '#8b949e' };
    const category = optStr(t.category, 60);
    if (category) def.category = category;
    if (t.element === true) def.element = true;
    if (typeof t.elementId === 'string') def.elementId = t.elementId.slice(0, 500);
    tags.push(def);
  }
  meta.tags = tags;

  // line and block ids
  const used = new Set<string>();
  const idFor = (raw: unknown): string => {
    const id = typeof raw === 'string' && SAFE_ID.test(raw) && !used.has(raw) ? raw : gen();
    used.add(id);
    return id;
  };
  const renamed = new Map<string, string>();
  const lineIds = new Map<string, string>();
  const duplicateLineIds = new Set<string>();

  const cleanRun = (r: unknown): TextRun | null => {
    if (!isObj(r) || typeof r.text !== 'string') return null;
    const run: TextRun = { text: r.text };
    if (r.bold === true) run.bold = true;
    if (r.italic === true) run.italic = true;
    if (r.underline === true) run.underline = true;
    if (r.del === true) run.del = true;
    const rev = optStr(r.rev, 64);
    if (rev) run.rev = rev;
    const runTags = [...new Set((Array.isArray(r.tags) ? r.tags : []).flatMap((t) => (typeof t === 'string' && tagIds.has(t) ? [tagIds.get(t)!] : [])))];
    if (runTags.length) run.tags = runTags.sort();
    return run;
  };
  const cleanLine = (l: unknown): Line | null => {
    if (!isObj(l)) return null;
    const id = idFor(l.id);
    if (typeof l.id === 'string') {
      if (l.id !== id) renamed.set(l.id, id);
      if (lineIds.has(l.id)) { lineIds.delete(l.id); duplicateLineIds.add(l.id); }
      else if (!duplicateLineIds.has(l.id)) lineIds.set(l.id, id);
    }
    const line: Line = { kind: 'line', id, type: typeOf(l.type), runs: (Array.isArray(l.runs) ? l.runs : []).flatMap((r) => cleanRun(r) || []) };
    const sceneNumber = optStr(l.sceneNumber, 20);
    if (sceneNumber) line.sceneNumber = sceneNumber;
    if (l.omitted === true) line.omitted = true;
    const color = optStr(l.color, 40);
    if (color) line.color = color;
    // margins are inches on a page, levels are outline depths: anything outside is clamped
    const range = { level: [1, 6], ml: [-1.5, 8], mr: [-1.5, 8] } as const;
    for (const k of ['level', 'ml', 'mr'] as const) {
      const n = optNum(l[k]);
      if (n !== undefined) line[k] = Math.max(range[k][0], Math.min(range[k][1], k === 'level' ? Math.round(n) : n));
    }
    for (const k of ['lockedBy', 'revLine', 'revType', 'revOmit'] as const) {
      const v = optStr(l[k], 200);
      if (v) line[k] = v;
    }
    return line;
  };

  const blocks: Block[] = [];
  for (const b of Array.isArray(src.blocks) ? src.blocks : []) {
    if (isObj(b) && b.kind === 'columns') {
      const columns = (Array.isArray(b.columns) ? b.columns : []).filter(Array.isArray).map((col) => (col as unknown[]).flatMap((l) => cleanLine(l) || []));
      if (!columns.length) continue;
      const variant = (typeof b.variant === 'string' && COLUMN_VARIANTS.has(b.variant) ? b.variant : 'dual') as ColumnsBlock['variant'];
      const id = idFor(b.id);
      if (typeof b.id === 'string' && b.id !== id) renamed.set(b.id, id);
      blocks.push({ kind: 'columns', id, variant, columns });
    } else {
      const line = cleanLine(b);
      if (line) blocks.push(line);
    }
  }

  // locked page anchors follow renamed blocks; anchors to nothing are dropped
  const lp = meta.lockedPages as unknown;
  if (isObj(lp)) {
    const anchors = (Array.isArray(lp.anchors) ? lp.anchors : []).flatMap((a) => {
      if (!isObj(a) || typeof a.blockId !== 'string') return [];
      const blockId = renamed.get(a.blockId) || a.blockId;
      if (!used.has(blockId)) return [];
      return [{ blockId, offset: optNum(a.offset) ?? 0, label: optStr(a.label, 20) || '' }];
    });
    meta.lockedPages = { locked: lp.locked === true, anchors };
  } else delete meta.lockedPages;

  const result = { meta, blocks };
  const sourceMapping = sourceLineMapping(input as ScriptDoc);
  const mapping = sourceMapping ? new Map([...sourceMapping].flatMap(([from, intermediate]) => {
    const to = lineIds.get(intermediate);
    return to ? [[from, to] as const] : [];
  })) : lineIds;
  rememberLineMapping(result, mapping);
  return result;
}
