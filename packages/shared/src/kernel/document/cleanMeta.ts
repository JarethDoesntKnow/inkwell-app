import type { ScriptDoc, TagDef, TitlePage } from '../../model.js';
import { CARRIED_ASSETS_ALIAS, CARRIED_ENVELOPE_ALIAS, type CarriedAlias } from './carried.js';

export interface MetadataFormatPolicy {
  hasTemplate(id: string): boolean;
  elements(meta: ScriptDoc['meta']): Readonly<Record<string, unknown>>;
}

export const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
export const optStr = (v: unknown, max = 200) => (typeof v === 'string' && v ? v.slice(0, max) : undefined);
export const optNum = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

const TITLE_FIELDS = ['title', 'credit', 'authors', 'source', 'draftDate', 'contact', 'copyright', 'notes'] as const;
const MAX_TITLE_FIELD = 4000;
const optBool = (v: unknown) => (typeof v === 'boolean' ? v : undefined);
const FORMAT_FIELDS: Record<string, 'string' | 'number' | 'boolean'> = {
  label: 'string', marginLeft: 'number', width: 'number', uppercase: 'boolean', spaceBefore: 'number', lineSpacing: 'number', align: 'string', bold: 'boolean', italic: 'boolean', underline: 'boolean', prefix: 'string', suffix: 'string', print: 'boolean', next: 'string', tab: 'string', shiftTab: 'string', pageBreakBefore: 'boolean', key: 'string', custom: 'boolean',
};
/** Sensible ranges for numeric format fields (inches, blank lines, line spacing). */
const FORMAT_RANGES: Record<string, readonly [number, number]> = { marginLeft: [0, 8], width: [0.5, 8.5], spaceBefore: [0, 10], lineSpacing: [0.5, 4] };

/** An element format: only known fields, each of the right type (numbers finite, text short). */
function cleanFormat(v: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, type] of Object.entries(FORMAT_FIELDS)) {
    const x = v[k];
    if (type === 'string' && typeof x === 'string') out[k] = x.slice(0, 80);
    else if (type === 'number' && typeof x === 'number' && Number.isFinite(x)) out[k] = Math.max(FORMAT_RANGES[k][0], Math.min(FORMAT_RANGES[k][1], x));
    else if (type === 'boolean' && typeof x === 'boolean') out[k] = x;
  }
  if (out.align !== undefined && !['left', 'center', 'right'].includes(out.align as string)) delete out.align;
  return out;
}

/**
 * Script settings from a file: every field the app reads gets the type it
 * expects or falls back to its default; unknown fields are dropped.
 */
export function cleanMeta(src: Record<string, unknown>, base: ScriptDoc['meta'], format: MetadataFormatPolicy, carried: readonly CarriedAlias[] = []): ScriptDoc['meta'] {
  const meta: ScriptDoc['meta'] = { ...base };
  meta.template = typeof src.template === 'string' && format.hasTemplate(src.template) ? src.template : 'feature';
  if (typeof src.lang === 'string' && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(src.lang)) meta.lang = src.lang;

  if (isObj(src.titlePage)) {
    const tp: TitlePage = {};
    for (const k of TITLE_FIELDS) {
      const v = src.titlePage[k];
      if (typeof v === 'string' && v) tp[k] = v.slice(0, MAX_TITLE_FIELD);
    }
    if (isObj(src.titlePage.extra)) {
      const extra: Record<string, string> = {};
      for (const [k, v] of Object.entries(src.titlePage.extra).slice(0, 50)) if (typeof v === 'string' && k && k !== '__proto__' && k !== 'constructor') extra[k.slice(0, 80)] = v.slice(0, MAX_TITLE_FIELD);
      if (Object.keys(extra).length) tp.extra = extra;
    }
    meta.titlePage = tp;
  }
  if (isObj(src.sceneNumbers)) meta.sceneNumbers = { show: optBool(src.sceneNumbers.show) ?? true, locked: optBool(src.sceneNumbers.locked) ?? false };
  if (isObj(src.lockedPages)) {
    // shape checked here; anchors pointing at nothing are dropped against the blocks on import
    const anchors = (Array.isArray(src.lockedPages.anchors) ? src.lockedPages.anchors : []).flatMap((a) =>
      isObj(a) && typeof a.blockId === 'string' ? [{ blockId: a.blockId, offset: optNum(a.offset) ?? 0, label: optStr(a.label, 20) || '' }] : [],
    );
    meta.lockedPages = { locked: src.lockedPages.locked === true, anchors };
  }
  if (isObj(src.revisions)) {
    const r = src.revisions;
    const drafts = (Array.isArray(r.drafts) ? r.drafts : []).slice(0, 100).flatMap((d) =>
      isObj(d) && typeof d.id === 'string' && d.id ? [{ id: d.id.slice(0, 64), name: optStr(d.name, 80) || 'Revision', color: optStr(d.color, 40) || '#a0c4ff', date: optStr(d.date, 40) || '' }] : [],
    );
    meta.revisions = { drafts, mark: optStr(r.mark, 4) || '*' };
    if (typeof r.current === 'string' && drafts.some((d) => d.id === r.current)) meta.revisions.current = r.current;
    if (r.headerAllPages === true) meta.revisions.headerAllPages = true;
  }
  if (typeof src.columnCount === 'number' && Number.isInteger(src.columnCount) && src.columnCount >= 1 && src.columnCount <= 8) meta.columnCount = src.columnCount;
  // custom line types: plain slug ids only (they become object keys and CSS classes)
  if (Array.isArray(src.customTypes)) {
    const seen = new Set<string>();
    const types = src.customTypes.slice(0, 50).flatMap((c) => {
      if (!isObj(c) || typeof c.id !== 'string' || !/^[a-z0-9-]{1,40}$/.test(c.id) || seen.has(c.id) || typeof c.label !== 'string') return [];
      seen.add(c.id);
      return [{ ...cleanFormat(c), id: c.id }];
    });
    if (types.length) meta.customTypes = types as unknown as ScriptDoc['meta']['customTypes'];
  }
  if (isObj(src.formatOverrides)) {
    const known = format.elements(meta);
    const overrides: Record<string, Record<string, unknown>> = {};
    for (const [k, v] of Object.entries(src.formatOverrides)) if (Object.hasOwn(known, k) && isObj(v)) overrides[k] = cleanFormat(v);
    if (Object.keys(overrides).length) meta.formatOverrides = overrides as ScriptDoc['meta']['formatOverrides'];
  }
  meta.tags = Array.isArray(src.tags) ? (src.tags as TagDef[]) : []; // cleaned with the blocks below
  for (const { metaKey } of [CARRIED_ENVELOPE_ALIAS, CARRIED_ASSETS_ALIAS, ...carried]) if (src[metaKey] !== undefined) meta[metaKey] = src[metaKey];
  return meta;
}
