import type { ColumnsVariant, ElementType, BuiltinElementType } from './kernel/document/elementTypes.js';
export type { ColumnsVariant, ElementType, BuiltinElementType } from './kernel/document/elementTypes.js';
import type { CarriedData } from './kernel/document/carried.js';
import type { ElementFormat } from './kernel/document/format.js';

/**
 * Inkwell screenplay document model.
 *
 * The same model is produced from the collaborative ProseMirror/Yjs document
 * (see `pm.ts`) and from every importer, and is consumed by the pagination
 * engine, every exporter and every report. Keeping a single plain-data model
 * is what lets the on-screen page view and the PDF break pages identically.
 */

export interface TextRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  /** Revision draft id this text was inserted/changed in. */
  rev?: string;
  /** Text deleted while revision tracking was on (kept until accepted). */
  del?: boolean;
  /** Tagger tag ids applied to this run. */
  tags?: string[];
}

export interface Line {
  kind: 'line';
  id: string;
  type: ElementType;
  runs: TextRun[];
  /** Scene heading only: locked/assigned scene number (e.g. "12A"). */
  sceneNumber?: string;
  /** Scene heading only: the scene was omitted; prints as OMITTED placeholder. */
  omitted?: boolean;
  /** Scene heading only: card colour. */
  color?: string;
  /** Section depth (1 = act, 2 = sequence, 3 = sub-sequence). */
  level?: number;
  /** Per-line margin overrides in inches (from the draggable ruler). */
  ml?: number;
  mr?: number;
  /** Locked against edits by collaborators (user id of locker). */
  lockedBy?: string;
  /**
   * Line structure changed in a revision draft: "<draft>:added" (a new line),
   * "<draft>:split" (split off the line above) or "<draft>:deleted" (an empty
   * line of a deleted scene). Rejecting removes an added line and joins a split
   * one back; accepting removes a deleted one. Otherwise the marker is cleared.
   */
  revLine?: string;
  /** Element-type changes in drafts, oldest first: "<draft>:<previous type>|…". */
  revType?: string;
  /** Scene heading omitted in this revision draft (Reject restores the scene). */
  revOmit?: string;
}

export interface ColumnsBlock {
  kind: 'columns';
  id: string;
  variant: ColumnsVariant;
  columns: Line[][];
}

export type Block = Line | ColumnsBlock;

export interface TitlePage {
  title?: string;
  credit?: string;
  authors?: string;
  source?: string;
  draftDate?: string;
  contact?: string;
  copyright?: string;
  notes?: string;
  /** Extra key/value pairs (preserved by Fountain round trips). */
  extra?: Record<string, string>;
}

export interface RevisionDraft {
  id: string;
  name: string;
  color: string;
  /** ISO date */
  date: string;
}

export interface PageAnchor {
  /** Block id the page starts with (top-level block id). */
  blockId: string;
  /** Character offset into the block text where the page starts (0 = whole block). */
  offset: number;
  /** Locked page number label, e.g. "12". */
  label: string;
}

export interface ScriptMeta {
  [key: string]: unknown;
  /** Template / format id (feature, multicam, singlecam, stageplay, av, multicolumn). */
  template: string;
  /** Per-element format overrides keyed by element type. */
  formatOverrides?: Record<string, Partial<ElementFormat>>;
  /** Custom line types added by the user. */
  customTypes?: ElementFormat[];
  /** BCP-47 language for spellcheck, CONT'D/MORE localisation and translation. */
  lang?: string;
  titlePage?: TitlePage;
  sceneNumbers?: {
    show: boolean;
    locked: boolean;
  };
  lockedPages?: {
    locked: boolean;
    anchors: PageAnchor[];
  };
  revisions?: {
    drafts: RevisionDraft[];
    /** Currently active (tracking) draft id, if revision mode is on. */
    current?: string;
    /** Print revision header on every page instead of only revised pages. */
    headerAllPages?: boolean;
    /** Mark character, default "*". */
    mark?: string;
  };
  /** Columns for multi-column documents. */
  columnCount?: number;
  /** Tag definitions for the tagger. */
  tags?: TagDef[];
  /** Extension data carried in exports and removed before script storage. */
  extensions?: CarriedData;
}

export interface TagDef {
  elementId?: string;
  id: string;
  name: string;
  color: string;
  category?: string;
  /**
   * The tag names one breakdown element (set by the breakdown tagger), so its
   * name is the element's name. Without it, a cast tag takes the tagged text
   * as the character's name.
   */
  element?: boolean;
}

export interface ScriptDoc {
  meta: ScriptMeta;
  blocks: Block[];
}

// ---------------------------------------------------------------------------
// helpers

let idCounter = 0;
export function newId(prefix = 'b'): string {
  idCounter = (idCounter + 1) % 1e6;
  const rnd = Math.random().toString(36).slice(2, 8);
  return `${prefix}${Date.now().toString(36)}${idCounter.toString(36)}${rnd}`;
}

/** Deterministic id generator used by importers in tests. */
export function seqIds(prefix = 'e'): () => string {
  let n = 0;
  return () => `${prefix}${++n}`;
}

export function lineText(line: Line, opts: { includeDeleted?: boolean } = {}): string {
  let s = '';
  for (const r of line.runs) {
    if (r.del && !opts.includeDeleted) continue;
    s += r.text;
  }
  return s;
}

export function mkLine(type: ElementType, text: string, id: string, extra: Partial<Line> = {}): Line {
  return { kind: 'line', id, type, runs: text ? [{ text }] : [], ...extra };
}

/** Iterate all lines in document order (columns flattened column by column). */
export function* allLines(doc: ScriptDoc | Block[]): Generator<Line> {
  const blocks = Array.isArray(doc) ? doc : doc.blocks;
  for (const b of blocks) {
    if (b.kind === 'line') yield b;
    else for (const col of b.columns) for (const l of col) yield l;
  }
}

export function emptyDoc(template = 'feature'): ScriptDoc {
  return {
    meta: {
      template,
      lang: 'en',
      titlePage: {},
      sceneNumbers: { show: true, locked: false },
      lockedPages: { locked: false, anchors: [] },
      revisions: { drafts: [], mark: '*' },
      tags: [],
    },
    blocks: [],
  };
}

/** Normalise runs: merge adjacent runs with identical formatting and drop empties. */
export function normalizeRuns(runs: TextRun[]): TextRun[] {
  const out: TextRun[] = [];
  for (const r of runs) {
    if (!r.text) continue;
    const prev = out[out.length - 1];
    if (prev && sameStyle(prev, r)) prev.text += r.text;
    else out.push({ ...r });
  }
  return out;
}

export function sameStyle(a: TextRun, b: TextRun): boolean {
  return (
    !!a.bold === !!b.bold &&
    !!a.italic === !!b.italic &&
    !!a.underline === !!b.underline &&
    (a.rev || '') === (b.rev || '') &&
    !!a.del === !!b.del &&
    (a.tags || []).join(',') === (b.tags || []).join(',')
  );
}

/** Slice runs by plain-text offsets (deleted runs excluded from offsets unless includeDeleted). */
export function sliceRuns(runs: TextRun[], start: number, end: number, includeDeleted = false): TextRun[] {
  const out: TextRun[] = [];
  let pos = 0;
  for (const r of runs) {
    if (r.del && !includeDeleted) {
      // zero-width for offsets; keep deleted runs that sit inside the slice so marks survive
      if (pos > start && pos <= end) out.push({ ...r });
      continue;
    }
    const rs = pos;
    const re = pos + r.text.length;
    pos = re;
    if (re <= start || rs >= end) continue;
    const a = Math.max(start, rs) - rs;
    const b = Math.min(end, re) - rs;
    out.push({ ...r, text: r.text.slice(a, b) });
  }
  return out;
}

export const BUILTIN_TYPES: BuiltinElementType[] = [
  'scene',
  'action',
  'character',
  'parenthetical',
  'dialogue',
  'transition',
  'shot',
  'centered',
  'note',
  'lyrics',
  'section',
  'synopsis',
  'pagebreak',
  'video',
  'audio',
  'text',
];

export function isDialogueType(t: ElementType): boolean {
  return t === 'character' || t === 'parenthetical' || t === 'dialogue' || t === 'lyrics';
}

/** Strip extensions like (V.O.), (O.S.), (CONT'D) and the dual-dialogue caret. */
export function characterName(text: string): string {
  return text
    .replace(/\^\s*$/, '')
    .replace(/\s*\((?:[^)]*)\)\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}
