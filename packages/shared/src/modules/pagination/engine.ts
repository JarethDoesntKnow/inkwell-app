/**
 * Deterministic screenplay pagination.
 *
 * This single module decides every line break and page break. The editor's
 * page view, the HTML print preview and the PDF exporter all render its
 * output, so page counts and breaks are identical everywhere.
 *
 * Rules implemented (industry practice, Final Draft-like):
 *  - 12pt Courier: 10 chars/inch, 6 lines/inch; greedy word wrap that matches
 *    browser wrapping of monospace text (break at spaces, after hyphens).
 *  - Scene headings, shots and printed sections never sit at the bottom of a
 *    page without at least two lines of what follows.
 *  - A character cue always has its first parenthetical and at least two lines
 *    (or all, if shorter) of dialogue below it.
 *  - A parenthetical is never the last line on a page.
 *  - Dialogue can break across pages only at a sentence boundary, leaving at
 *    least two lines on each side; the page ends with (MORE) and the next page
 *    starts with CHARACTER (CONT'D).
 *  - Action breaks only at sentence boundaries with two lines on each side.
 *  - Transitions are never the first line of a page if the preceding block
 *    can carry them.
 *  - Dual dialogue and other column blocks are kept together.
 *  - Consecutive speeches by the same character get an automatic (CONT'D).
 *  - Locked pages: every locked page keeps its starting point; overflow
 *    creates A-pages (12A, 12B…) instead of renumbering later pages.
 */
import { isLineDeleted } from '../../kernel/document/printed.js';
import {
  type Block,
  type ColumnsBlock,
  type ElementType,
  type Line,
  type ScriptDoc,
  type TextRun,
  characterName,
  lineText,
  sliceRuns,
} from '../../model.js';
import {
  type Format,
  type ElementFormat,
  charsFor,
  columnBoxes,
  columnElementGeometry,
  elementFormat,
  langStrings,
  linesPerPage,
  resolveFormat,
} from '../formatting/index.js';

export interface PageLine {
  /** Line slot on the page, 0 = first body line at the top margin. */
  slot: number;
  /** Left edge (inches) and width (inches) of the text box. */
  x: number;
  width: number;
  align: 'left' | 'center' | 'right';
  runs: TextRun[];
  type: ElementType;
  /** Top-level block id, and the line id (differs inside column blocks). */
  blockId: string;
  lineId: string;
  /** Plain-text offsets of the line text this page line covers. */
  start: number;
  end: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  /** Revision draft id if any text on this line was revised. */
  revised?: string;
  synthetic?: 'more' | 'contd' | 'omitted';
  /** Scene number printed in the margins (first line of a scene heading). */
  sceneNumber?: string;
  /** Element is not normally printed (notes/sections/synopses when shown). */
  nonPrinting?: boolean;
}

export interface Page {
  index: number;
  label: string;
  lines: PageLine[];
  /** Number of line slots used. */
  used: number;
  /** Revision draft ids that appear on this page. */
  revisions: string[];
  /** Where the page starts in the document. */
  start: { blockId: string; offset: number } | null;
  /** True when this page continues a split dialogue from the previous page. */
  continuesSpeech?: boolean;
}

/** Page break as seen by the editor's page view. */
export interface BreakInfo {
  /** Line where the new page begins and the plain-text offset in that line (0 = before it). */
  lineId: string;
  offset: number;
  /** Line slots used on the page that ends here. */
  used: number;
  /** Label of the page that begins here. */
  label: string;
  /** Speech continues across the break. */
  more?: { cue: string };
  /** For column blocks: break before the whole block. */
  blockId: string;
}

export interface Layout {
  format: Format;
  pages: Page[];
  breaks: BreakInfo[];
  linesPerPage: number;
  sceneNumbers: Map<string, string>;
  contd: Set<string>;
  /** First page index for each line id. */
  linePage: Map<string, number>;
  /** Estimated screen time in minutes (≈1 page per minute, eighth-page precision). */
  minutes: number;
  /** Total length in eighths of a page. */
  eighths: number;
}

export interface PaginateOptions {
  /** Print notes, sections and synopses (e.g. "PDF with notes"). */
  includeNonPrinting?: boolean;
  /** Include text deleted in revision mode (struck through). */
  includeDeleted?: boolean;
  /** Override the document's locked-page anchors (unlocked pagination). */
  ignoreLockedPages?: boolean;
}

// ---------------------------------------------------------------------------
// Word wrap

export interface Wrapped {
  start: number;
  end: number;
}

/**
 * Greedy word wrap of monospace text into lines of at most `cols` columns.
 * Mirrors browser behaviour: break opportunities are spaces (which hang and
 * are dropped) and positions after a hyphen; over-long words hard-break.
 * Embedded "\n" force a break.
 */
export function wrapText(text: string, cols: number): Wrapped[] {
  const out: Wrapped[] = [];
  const paras = text.split('\n');
  let base = 0;
  for (const p of paras) {
    wrapPara(p, cols, base, out);
    base += p.length + 1;
  }
  return out;
}

function wrapPara(text: string, cols: number, base: number, out: Wrapped[]) {
  const n = text.length;
  if (n === 0) {
    out.push({ start: base, end: base });
    return;
  }
  let i = 0;
  while (i < n) {
    // trailing content fits
    let lineEnd = n;
    while (lineEnd > i && text[lineEnd - 1] === ' ') lineEnd--;
    if (lineEnd - i <= cols) {
      out.push({ start: base + i, end: base + lineEnd });
      return;
    }
    const limit = i + cols;
    let brk = -1;
    let next = -1;
    for (let p = limit; p > i; p--) {
      if (text[p] === ' ') {
        // the line is [i, p) minus trailing spaces
        let e = p;
        while (e > i && text[e - 1] === ' ') e--;
        if (e === i) continue;
        brk = e;
        next = p;
        break;
      }
      if (p < limit + 1 && text[p - 1] === '-' && p - 1 > i && text[p - 2] !== ' ' && p <= limit) {
        brk = p;
        next = p;
        break;
      }
    }
    if (brk < 0) {
      brk = limit;
      next = limit;
    }
    out.push({ start: base + i, end: base + brk });
    i = next;
    while (i < n && text[i] === ' ') i++;
  }
}

/** Positions just after sentence ends (". ", "? ", "! ", "… ", "-- ") usable as split points. */
export function sentenceBoundaries(text: string): number[] {
  const out: number[] = [];
  const re = /([.?!…]+["'”’)\]]*|--)(\s+)(?=\S)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) out.push(m.index + m[1].length + m[2].length);
  return out;
}

// ---------------------------------------------------------------------------
// Scene numbers & CONT'D

export function computeSceneNumbers(blocks: Block[], locked: boolean): Map<string, string> {
  const heads: Line[] = [];
  for (const b of blocks) if (b.kind === 'line' && b.type === 'scene') heads.push(b);
  const out = new Map<string, string>();
  // unlocked, or locked with nothing issued yet (e.g. the lock was undone): 1, 2, 3…
  if (!locked || !heads.some((h) => h.sceneNumber)) {
    heads.forEach((h, i) => out.set(h.id, String(i + 1)));
    return out;
  }
  const used = new Set(heads.map((h) => h.sceneNumber).filter(Boolean) as string[]);
  let prev: string | null = null;
  for (let i = 0; i < heads.length; ) {
    const h = heads[i];
    if (h.sceneNumber) {
      prev = h.sceneNumber;
      out.set(h.id, h.sceneNumber);
      i++;
      continue;
    }
    // a run of new scenes between two issued numbers (prev .. next)
    let j = i;
    while (j < heads.length && !heads[j].sceneNumber) j++;
    const next = j < heads.length ? heads[j].sceneNumber! : null;
    // after prev the usual labels are prev+A, prev+B…; when that is already
    // taken by a later scene (e.g. inserting between 2 and an existing 2A),
    // or before the first issued scene, prefix the following number instead
    // (A2A, B2A… / A1, B1…) so the order stays right and issued numbers never change
    const suffix = prev !== null && !used.has(nextSceneLabel(prev));
    let k = 0;
    let label: string | null = prev;
    for (; i < j; i++) {
      if (suffix) {
        label = nextSceneLabel(label!);
        while (used.has(label)) label = nextSceneLabel(label);
      } else {
        const base: string = next ?? (prev !== null ? nextSceneLabel(prev) : '1');
        do label = letters(k++) + base;
        while (used.has(label));
      }
      used.add(label!);
      out.set(heads[i].id, label!);
    }
    prev = label;
  }
  return out;
}

/** 0 -> A, 25 -> Z, 26 -> AA */
export function letters(i: number): string {
  let s = '';
  let n = i + 1;
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/** "5" -> "5A", "5A" -> "5B", "5Z" -> "5AA", "A1" -> "A1A". */
export function nextSceneLabel(prev: string): string {
  const m = prev.match(/^(.*\d)([A-Z]+)$/);
  if (!m) return prev + 'A';
  let n = 0;
  for (const c of m[2]) n = n * 26 + (c.charCodeAt(0) - 64);
  return m[1] + letters(n);
}

export const sceneNumbersFor = computeSceneNumbers;

export function computeContd(blocks: Block[]): Set<string> {
  const out = new Set<string>();
  let last: string | null = null;
  for (const b of blocks) {
    if (b.kind === 'columns') {
      last = null;
      continue;
    }
    if (b.type === 'scene' || b.type === 'section' || b.type === 'pagebreak') last = null;
    else if (b.type === 'character') {
      const t = lineText(b);
      const name = characterName(t);
      if (name && name === last && !/CONT/i.test(t)) out.add(b.id);
      last = name;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Units

interface Geometry {
  x: number;
  width: number;
  cols: number;
  align: 'left' | 'center' | 'right';
}

interface Unit {
  kind: 'line' | 'columns';
  block: Block;
  line?: Line;
  type: ElementType;
  fmt: ElementFormat;
  geo: Geometry;
  /** Plain text range of the line covered by this unit. */
  start: number;
  end: number;
  text: string; // plain text of whole line
  display: string; // display text for [start, end), with prefix/suffix
  prefixLen: number;
  wraps: Wrapped[];
  spacing: number;
  spaceBefore: number;
  nonPrinting: boolean;
  contdSuffix: string;
  /** For column units: pre-laid column lines. */
  colLines?: { lines: PageLine[]; height: number };
}

function upper(s: string): string {
  let o = '';
  for (const ch of s) {
    const u = ch.toUpperCase();
    o += u.length === ch.length ? u : ch;
  }
  return o;
}

function geometryFor(f: Format, fmt: ElementFormat, line?: Line): Geometry {
  let x = fmt.marginLeft;
  let width = fmt.width;
  if (line?.ml != null) {
    width += x - line.ml;
    x = line.ml;
  }
  if (line?.mr != null) width = f.page.pageWidth - line.mr - x;
  width = Math.max(0.5, width);
  return { x, width, cols: charsFor(width), align: fmt.align || 'left' };
}

class Builder {
  f: Format;
  lang: ReturnType<typeof langStrings>;
  opts: PaginateOptions;
  contd: Set<string>;
  sceneNumbers: Map<string, string>;
  showSceneNumbers: boolean;

  constructor(doc: ScriptDoc, opts: PaginateOptions) {
    this.f = resolveFormat(doc.meta);
    this.lang = langStrings(doc.meta.lang);
    this.opts = opts;
    this.contd = this.f.autoContd ? computeContd(doc.blocks) : new Set();
    this.sceneNumbers = sceneNumbersFor(doc.blocks, !!doc.meta.sceneNumbers?.locked);
    this.showSceneNumbers = doc.meta.sceneNumbers?.show !== false && this.f.sceneNumberSide !== 'none';
  }

  /** Lines a revision removes (all words struck, or an emptied line of a deleted scene) take no space in print. */
  goneInPrint(line: Line): boolean {
    if (this.opts.includeDeleted) return false;
    return isLineDeleted(line);
  }

  printable(type: ElementType): boolean {
    const fmt = elementFormat(this.f, type);
    return fmt.print !== false || !!this.opts.includeNonPrinting;
  }

  plain(line: Line): string {
    return lineText(line, { includeDeleted: this.opts.includeDeleted });
  }

  lineUnit(block: Block, line: Line, start: number, end: number, geo?: Geometry): Unit {
    const fmt = elementFormat(this.f, line.type);
    const text = this.plain(line);
    let body = text.slice(start, end);
    let contdSuffix = '';
    if (line.type === 'scene' && line.omitted) body = this.lang.omitted;
    if (line.type === 'character' && start === 0 && this.contd.has(line.id)) contdSuffix = ` (${this.lang.contd})`;
    if (fmt.uppercase) body = upper(body);
    const prefix = start === 0 ? fmt.prefix || '' : '';
    const suffix = end >= text.length ? fmt.suffix || '' : '';
    const display = prefix + body + suffix + contdSuffix;
    const g = geo || geometryFor(this.f, fmt, line);
    const wraps = wrapText(display, g.cols);
    return {
      kind: 'line',
      block,
      line,
      type: line.type,
      fmt,
      geo: g,
      start,
      end,
      text,
      display,
      prefixLen: prefix.length,
      wraps,
      spacing: fmt.lineSpacing || 1,
      spaceBefore: fmt.spaceBefore,
      nonPrinting: fmt.print === false,
      contdSuffix,
    };
  }

  height(u: Unit): number {
    if (u.colLines) return u.colLines.height;
    const n = Math.max(1, u.wraps.length);
    return 1 + (n - 1) * u.spacing;
  }

  /** Render unit lines starting at slot `y`. */
  emit(u: Unit, y: number, wrapsFrom = 0, wrapsTo = u.wraps.length): PageLine[] {
    if (u.colLines) return u.colLines.lines.map((l) => ({ ...l, slot: l.slot + y }));
    const out: PageLine[] = [];
    const line = u.line!;
    const sn = line.type === 'scene' && this.showSceneNumbers ? this.sceneNumbers.get(line.id) : undefined;
    for (let i = wrapsFrom; i < wrapsTo; i++) {
      const w = u.wraps[i];
      const runs = this.runsFor(u, w.start, w.end);
      // a line added or split in a draft is revised even where its words are original
      const revised = runs.find((r) => r.rev)?.rev ?? (line.revLine ? line.revLine.split(':')[0] : line.revType ? line.revType.split('|').pop()!.split(':')[0] : line.revOmit?.split(':')[0]);
      // text offsets of this wrapped line
      const ts = u.start + Math.max(0, w.start - u.prefixLen);
      const te = u.start + Math.max(0, Math.min(u.end - u.start, w.end - u.prefixLen));
      out.push({
        slot: y + (i - wrapsFrom) * u.spacing,
        x: u.geo.x,
        width: u.geo.width,
        align: u.geo.align,
        runs,
        type: u.type,
        blockId: u.block.id,
        lineId: line.id,
        start: ts,
        end: te,
        bold: u.fmt.bold,
        italic: u.fmt.italic,
        underline: u.fmt.underline,
        revised,
        synthetic: line.type === 'scene' && line.omitted ? 'omitted' : undefined,
        sceneNumber: i === 0 && u.start === 0 ? sn : undefined,
        nonPrinting: u.nonPrinting || undefined,
      });
    }
    return out;
  }

  /** Styled runs for display range [a, b) of a unit. */
  runsFor(u: Unit, a: number, b: number): TextRun[] {
    const line = u.line!;
    const out: TextRun[] = [];
    const bodyLen = u.display.length - u.prefixLen - (u.end >= u.text.length ? (u.fmt.suffix || '').length : 0) - u.contdSuffix.length;
    // prefix
    if (a < u.prefixLen) out.push({ text: u.display.slice(a, Math.min(b, u.prefixLen)) });
    const ba = Math.max(0, a - u.prefixLen);
    const bb = Math.min(bodyLen, b - u.prefixLen);
    if (bb > ba) {
      if (line.type === 'scene' && line.omitted) out.push({ text: u.display.slice(u.prefixLen + ba, u.prefixLen + bb) });
      else {
        const sl = sliceRuns(line.runs, u.start + ba, u.start + bb, !!this.opts.includeDeleted);
        for (const r of sl) out.push({ ...r, text: u.fmt.uppercase ? upper(r.text) : r.text });
      }
    } else if (bb === ba) {
      // pure deletion point inside this line still marks it revised
      const sl = sliceRuns(line.runs, u.start + ba, u.start + ba, false).filter((r) => r.del && r.rev);
      for (const r of sl) out.push({ ...r, text: '' });
    }
    const tailStart = u.prefixLen + bodyLen;
    if (b > tailStart) out.push({ text: u.display.slice(Math.max(a, tailStart), b) });
    if (!this.opts.includeDeleted) return out.map((r) => (r.del ? { ...r, text: '' } : r));
    return out;
  }

  columnsUnit(block: ColumnsBlock): Unit {
    const variant = block.variant;
    const boxes = columnBoxes(variant, block.columns.length);
    const lines: PageLine[] = [];
    let height = 0;
    block.columns.forEach((col, ci) => {
      const box = boxes[ci] || boxes[boxes.length - 1];
      let y = 0;
      let first = true;
      for (const l of col) {
        if (!this.printable(l.type) || this.goneInPrint(l)) continue;
        const fmt = elementFormat(this.f, l.type);
        const g = columnElementGeometry(variant, l.type, box);
        const geo: Geometry = { x: g.x, width: g.w, cols: charsFor(g.w), align: g.align || (fmt.align === 'right' ? 'right' : fmt.align === 'center' ? 'center' : 'left') };
        const u = this.lineUnit(block, l, 0, this.plain(l).length, geo);
        if (!first) y += u.spaceBefore;
        first = false;
        for (const pl of this.emit(u, y)) lines.push(pl);
        y += this.height(u);
      }
      height = Math.max(height, y);
    });
    const fmt = elementFormat(this.f, variant === 'dual' ? 'character' : 'action');
    return {
      kind: 'columns',
      block,
      type: 'columns',
      fmt,
      geo: { x: 0, width: 0, cols: 0, align: 'left' },
      start: 0,
      end: 0,
      text: '',
      display: '',
      prefixLen: 0,
      wraps: [],
      spacing: 1,
      spaceBefore: 1,
      nonPrinting: false,
      contdSuffix: '',
      colLines: { lines, height: Math.max(1, height) },
    };
  }
}

// ---------------------------------------------------------------------------
// Main entry

interface Segment {
  label: string;
  units: Unit[];
  /** First unit is the continuation of a speech cut by a locked page anchor. */
  speechCue?: string;
  /** A locked page that starts on a line removed in this revision (draft id). */
  cut?: string;
}

export function paginate(doc: ScriptDoc, opts: PaginateOptions = {}): Layout {
  const B = new Builder(doc, opts);
  const f = B.f;
  const L = linesPerPage(f.page);
  const anchors = !opts.ignoreLockedPages && doc.meta.lockedPages?.locked ? doc.meta.lockedPages.anchors : [];

  // Build ordered units, splitting lines at locked anchors.
  const anchorByBlock = new Map<string, { offset: number; label: string }[]>();
  for (const a of anchors) {
    const arr = anchorByBlock.get(a.blockId) || [];
    arr.push({ offset: a.offset, label: a.label });
    anchorByBlock.set(a.blockId, arr);
  }
  const segments: Segment[] = [{ label: '1', units: [] }];
  let lastCue = '';
  // a line a revision removes takes no space, but its revision mark moves to
  // the next printed line (so the cut still gets its asterisk and page header)
  let carry: string | undefined;
  const revOf = (l: Line) => l.runs.find((r) => r.rev)?.rev ?? (l.revLine ? l.revLine.split(':')[0] : undefined);
  for (const b0 of doc.blocks) {
    let b = b0;
    if (b.kind === 'line' && b.type === 'scene' && !b.omitted && B.goneInPrint(b) && doc.meta.sceneNumbers?.locked) {
      // a struck scene under locked numbers keeps its number as an OMITTED placeholder
      b = { ...b, omitted: true, revOmit: b.revOmit ?? revOf(b) };
    }
    if (b.kind === 'line' && B.printable(b.type) && B.goneInPrint(b)) {
      carry = carry ?? revOf(b);
      // a locked page that starts on a removed line still starts here: the next
      // printed lines belong to that page (its number must not vanish)
      const as = (anchorByBlock.get(b.id) || []).slice().sort((x, y) => x.offset - y.offset);
      if (as.length) segments.push({ label: as[as.length - 1].label, units: [], cut: revOf(b) || '' });
      continue;
    }
    if (carry && b.kind === 'line' && B.printable(b.type)) {
      b = { ...b, revOmit: b.revOmit ?? carry };
      carry = undefined;
    }
    if (b.kind === 'columns') {
      const as = anchorByBlock.get(b.id);
      if (as && as.length) segments.push({ label: as[0].label, units: [] });
      segments[segments.length - 1].units.push(B.columnsUnit(b));
      continue;
    }
    if (!B.printable(b.type) || B.goneInPrint(b)) continue;
    const text = B.plain(b);
    if (b.type === 'character') lastCue = characterName(text) || lastCue;
    const as = (anchorByBlock.get(b.id) || []).slice().sort((x, y) => x.offset - y.offset);
    let pos = 0;
    for (const a of as) {
      const off = Math.min(a.offset, text.length);
      if (off > pos) segments[segments.length - 1].units.push(B.lineUnit(b, b, pos, off));
      const seg: Segment = { label: a.label, units: [] };
      if (off > 0 && (b.type === 'dialogue' || b.type === 'parenthetical' || b.type === 'lyrics')) seg.speechCue = lastCue;
      segments.push(seg);
      pos = off;
    }
    if (pos < text.length || text.length === 0) segments[segments.length - 1].units.push(B.lineUnit(b, b, pos, text.length));
  }

  const pages: Page[] = [];
  const breaks: BreakInfo[] = [];

  for (let si = 0; si < segments.length; si++) {
    const seg = segments[si];
    if (si > 0 && seg.units.length === 0) {
      // a locked page whose every line was cut in a revision keeps its number
      // (an empty page with the revision header), so later pages don't renumber
      const next = segments[si + 1];
      if (seg.cut !== undefined && (!next || next.label !== seg.label)) pages.push({ index: 0, label: seg.label, lines: [], used: 0, revisions: seg.cut ? [seg.cut] : [], start: null });
      continue;
    }
    layoutSegment(B, seg, L, pages, breaks, si === 0, anchors.length > 0);
  }
  if (pages.length === 0) pages.push({ index: 0, label: '1', lines: [], used: 0, revisions: [], start: null });

  // Finalise: indices, revisions per page, breaks list from page starts
  const linePage = new Map<string, number>();
  pages.forEach((p, i) => {
    p.index = i;
    const revs = new Set<string>(p.revisions);
    for (const l of p.lines) {
      if (l.revised) revs.add(l.revised);
      if (!linePage.has(l.lineId)) linePage.set(l.lineId, i);
      if (!linePage.has(l.blockId)) linePage.set(l.blockId, i);
    }
    p.revisions = [...revs];
  });
  // an overflow page under locked pages (7A, 7B…) exists only because its locked
  // page grew in a revision: it is a new page to issue, so it carries that
  // page's revisions (header, "revised pages") even if its own lines are original
  if (anchors.length) {
    const lockedLabels = new Set(['1', ...anchors.map((a) => a.label)]);
    let run = new Set<string>();
    for (const p of pages) {
      if (lockedLabels.has(p.label)) run = new Set(p.revisions);
      else {
        for (const r of run) if (!p.revisions.includes(r)) p.revisions.push(r);
        for (const r of p.revisions) run.add(r);
      }
    }
  }
  const lastUsed = pages[pages.length - 1].used;
  const eighths = (pages.length - 1) * 8 + Math.max(1, Math.ceil((lastUsed / L) * 8));
  return {
    format: f,
    pages,
    breaks,
    linesPerPage: L,
    sceneNumbers: B.sceneNumbers,
    contd: B.contd,
    linePage,
    eighths,
    minutes: Math.round((eighths / 8) * 10) / 10,
  };
}

function minStart(B: Builder, units: Unit[], i: number): number {
  const u = units[i];
  if (!u) return 0;
  if (u.type === 'character') {
    // cue + parentheticals + first two dialogue lines
    let h = B.height(u);
    for (let j = i + 1; j < units.length; j++) {
      const v = units[j];
      if (v.type === 'parenthetical') {
        h += B.height(v);
        continue;
      }
      if (v.type === 'dialogue' || v.type === 'lyrics') h += Math.min(B.height(v), 1 + v.spacing);
      break;
    }
    return h;
  }
  if (u.kind === 'columns' || !isSplittable(u)) return B.height(u);
  if (keepsWithNext(u)) return B.height(u) + (units[i + 1] ? units[i + 1].spaceBefore + minStart(B, units, i + 1) : 0);
  return Math.min(B.height(u), 1 + u.spacing);
}

function keepsWithNext(u: Unit): boolean {
  return u.type === 'scene' || u.type === 'shot' || u.type === 'section' || u.type === 'synopsis' || u.type === 'character' || u.type === 'parenthetical' || u.type === 'video';
}

function isSplittable(u: Unit): boolean {
  return u.kind === 'line' && (u.type === 'action' || u.type === 'dialogue' || u.type === 'lyrics' || u.type === 'note' || u.type === 'text' || u.type === 'audio' || !!u.fmt.custom);
}

function isSpeechEl(u: Unit | undefined): boolean {
  return !!u && (u.type === 'dialogue' || u.type === 'lyrics' || u.type === 'parenthetical');
}

function layoutSegment(B: Builder, seg: Segment, L: number, pages: Page[], breaks: BreakInfo[], firstSegment: boolean, locked: boolean) {
  const units = seg.units;
  const f = B.f;
  let pageInSeg = 0;
  const label = () => (!locked ? String(pages.length + 1) : pageInSeg === 0 ? seg.label : seg.label + letters(pageInSeg - 1));
  let page: Page = { index: pages.length, label: label(), lines: [], used: 0, revisions: [], start: null };
  if (!firstSegment && units.length && pages.length) {
    const u0 = units[0];
    breaks.push({ lineId: u0.line ? u0.line.id : u0.block.id, blockId: u0.block.id, offset: u0.start, used: pages[pages.length - 1].used, label: page.label, ...(seg.speechCue ? { more: { cue: seg.speechCue } } : {}) });
  }
  pages.push(page);
  let y = 0;
  /** Units placed on the current page: index, y before space, page.lines length before. */
  let placed: { i: number; y: number; n: number }[] = [];

  const newPage = (u: Unit, offset: number | undefined, more?: { cue: string }) => {
    page.used = y;
    pageInSeg++;
    const off = offset ?? u.start;
    const p: Page = { index: pages.length, label: label(), lines: [], used: 0, revisions: [], start: { blockId: u.block.id, offset: off } };
    breaks.push({ lineId: u.line ? u.line.id : u.block.id, blockId: u.block.id, offset: off, used: page.used, label: p.label, more });
    pages.push(p);
    page = p;
    y = 0;
    placed = [];
    if (more) {
      page.lines.push(cueLine(B, more.cue, u, 0));
      page.continuesSpeech = true;
      y = 1;
    }
  };
  const place = (i: number, u: Unit, sb: number) => {
    placed.push({ i, y, n: page.lines.length });
    y += sb;
    for (const l of B.emit(u, y)) page.lines.push(l);
    y += B.height(u);
  };
  const truncate = (k: number) => {
    if (k >= placed.length) return;
    const p = placed[k];
    page.lines.length = p.n;
    y = p.y;
    placed.length = k;
  };

  if (units.length) {
    if (!firstSegment) page.start = { blockId: units[0].block.id, offset: units[0].start };
    if (seg.speechCue) {
      page.continuesSpeech = true;
      page.lines.push(cueLine(B, seg.speechCue, units[0], 0));
      y = 1;
    }
  }

  let cue = seg.speechCue || '';
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    if (u.type === 'character' && u.start === 0) cue = characterName(u.text) || cue;
    if (u.type === 'pagebreak') {
      const nxt = units[i + 1];
      if (y > 0 && nxt) newPage(nxt, undefined);
      continue;
    }
    if (u.fmt.pageBreakBefore && y > 0 && placed.length) newPage(u, undefined);
    const sb = y === 0 ? 0 : u.spaceBefore;
    const h = B.height(u);
    let need = sb + h;
    const nx = units[i + 1];
    if (keepsWithNext(u) && nx && nx.type !== 'pagebreak') {
      if (u.type === 'character' || u.type === 'parenthetical') need = sb + minSpeechStart(B, units, i);
      else need = sb + h + nx.spaceBefore + minStart(B, units, i + 1);
    }
    const avail = L - y;
    // A speech element followed by more of the same speech must leave room for (MORE)
    // unless the rest of the speech fits on this page as well.
    if (f.moreContd && isSpeechEl(u) && isSpeechEl(nx) && need <= avail) {
      let rest = 0;
      for (let j = i + 1; j < units.length && isSpeechEl(units[j]); j++) rest += units[j].spaceBefore + B.height(units[j]);
      if (sb + h + rest > avail && sb + h + 1 > avail) need = sb + h + 1;
    }
    if (need <= avail) {
      place(i, u, sb);
      continue;
    }

    const speech = u.type === 'dialogue' || u.type === 'lyrics';
    // 1. split inside this element at a sentence boundary
    if (y > 0 && isSplittable(u) && h + sb > avail) {
      const moreLines = speech && f.moreContd ? 1 : 0;
      const split = findSplit(B, u, avail - sb - moreLines);
      if (split) {
        const first = B.lineUnit(u.block, u.line!, u.start, split.offset);
        place(i, first, sb);
        const rest = B.lineUnit(u.block, u.line!, split.offset, u.end);
        if (speech && f.moreContd) {
          page.lines.push(moreLine(B, u, y));
          y += 1;
          newPage(rest, split.offset, { cue });
        } else newPage(rest, split.offset);
        units[i] = rest;
        i--;
        continue;
      }
    }

    // 2. top of page already: place regardless (force-split if taller than a page)
    if (y === 0 || placed.length === 0) {
      if (u.kind === 'line' && u.wraps.length > 1 && h > avail) {
        const fit = Math.max(1, Math.floor((avail - 1 - (speech && f.moreContd ? 1 : 0)) / u.spacing) + 1);
        const off = textOffsetAtWrap(u, fit);
        if (off > u.start && off < u.end) {
          place(i, B.lineUnit(u.block, u.line!, u.start, off), 0);
          const rest = B.lineUnit(u.block, u.line!, off, u.end);
          if (speech && f.moreContd) {
            page.lines.push(moreLine(B, u, y));
            y += 1;
            newPage(rest, off, { cue });
          } else newPage(rest, off);
          units[i] = rest;
          i--;
          continue;
        }
      }
      place(i, u, 0);
      continue;
    }

    // 3. move to the next page, pulling back elements that must stay with it.
    let k = placed.length;
    let back = i;
    if (isSpeechEl(u)) {
      while (k > 1 && placed[k - 1].i === back - 1 && units[back - 1].type === 'parenthetical') {
        k--;
        back--;
      }
      const prev = units[back - 1];
      if (f.moreContd && k >= 1 && placed[k - 1]?.i === back - 1 && (prev.type === 'dialogue' || prev.type === 'lyrics')) {
        truncate(k);
        page.lines.push(moreLine(B, prev, y));
        y += 1;
        newPage(units[back], undefined, { cue });
        i = back - 1;
        continue;
      }
    }
    while (k > 1 && placed[k - 1].i === back - 1 && keepsWithNext(units[back - 1])) {
      k--;
      back--;
    }
    if (u.type === 'transition' && back === i && k > 1 && placed[k - 1].i === i - 1 && units[i - 1].kind === 'line' && B.height(units[i - 1]) <= 4 && !isSpeechEl(units[i - 1])) {
      k--;
      back--;
    }
    if (k < placed.length) truncate(k);
    newPage(units[back], undefined);
    i = back - 1;
  }
  page.used = y;
}

function minSpeechStart(B: Builder, units: Unit[], i: number): number {
  let h = 0;
  for (let j = i; j < units.length; j++) {
    const v = units[j];
    if (j > i && v.type === 'character') break;
    if (v.type === 'character' || v.type === 'parenthetical') {
      h += B.height(v);
      continue;
    }
    if (v.type === 'dialogue' || v.type === 'lyrics') {
      const hv = B.height(v);
      // a short speech must stay whole; a long one needs two lines here
      h += v.wraps.length <= 3 ? hv : 1 + v.spacing;
    }
    break;
  }
  return h;
}

/** Find the best sentence-boundary split that fits `room` slots: ≥2 lines each side. */
function findSplit(B: Builder, u: Unit, room: number): { wrapIdx: number; offset: number } | null {
  if (u.kind !== 'line' || !u.line) return null;
  const maxLines = Math.floor((room - 1) / u.spacing) + 1;
  if (room < 1 || maxLines < 2) return null;
  const body = u.text.slice(u.start, u.end);
  const cands = sentenceBoundaries(body).map((p) => u.start + p);
  let best: { wrapIdx: number; offset: number } | null = null;
  for (const off of cands) {
    const first = B.lineUnit(u.block, u.line, u.start, off);
    const rest = B.lineUnit(u.block, u.line, off, u.end);
    const n1 = first.wraps.length;
    const n2 = rest.wraps.length;
    if (n1 < 2 || n2 < 2) continue;
    if (n1 > maxLines) break;
    best = { wrapIdx: n1, offset: off };
  }
  return best;
}

function textOffsetAtWrap(u: Unit, idx: number): number {
  const w = u.wraps[Math.min(idx, u.wraps.length - 1)];
  let off = u.start + Math.max(0, w.start - u.prefixLen);
  // advance past spaces so the next unit doesn't start with one
  while (off < u.end && u.text[off] === ' ') off++;
  return off;
}

function moreLine(B: Builder, u: Unit, slot: number): PageLine {
  const fmt = elementFormat(B.f, 'character');
  return {
    slot,
    x: fmt.marginLeft,
    width: fmt.width,
    align: fmt.align || 'left',
    runs: [{ text: `(${B.lang.more})` }],
    type: 'character',
    blockId: u.block.id,
    lineId: u.line?.id || u.block.id,
    start: u.start,
    end: u.start,
    synthetic: 'more',
  };
}

function cueLine(B: Builder, cue: string, u: Unit, slot: number): PageLine {
  const fmt = elementFormat(B.f, 'character');
  return {
    slot,
    x: fmt.marginLeft,
    width: fmt.width,
    align: fmt.align || 'left',
    runs: [{ text: `${cue} (${B.lang.contd})` }],
    type: 'character',
    blockId: u.block.id,
    lineId: u.line?.id || u.block.id,
    start: u.start,
    end: u.start,
    synthetic: 'contd',
  };
}

/** Plain text of a page line (synthetic or not). */
export function pageLineText(l: PageLine): string {
  return l.runs.filter((r) => !r.del).map((r) => r.text).join('');
}

/** Lock the current page breaks: returns anchors for every page after the first. */
export function lockPagesAnchors(layout: Layout): { blockId: string; offset: number; label: string }[] {
  return layout.pages.slice(1).filter((p) => p.start).map((p) => ({ blockId: p.start!.blockId, offset: p.start!.offset, label: p.label }));
}

/** Render a page as plain text with exact column positions (used by tests and TXT export). */
export function pageToText(page: Page, layout: Layout, opts: { header?: boolean } = {}): string {
  const L = layout.linesPerPage;
  const rows: string[] = Array.from({ length: L }, () => '');
  const put = (row: number, col: number, s: string) => {
    if (row < 0 || row >= rows.length) return;
    // a page is 8.5 in of 10-pitch text: a column outside it (from odd margins) goes to the nearest edge
    col = Number.isFinite(col) ? Math.max(0, Math.min(200, Math.round(col))) : 0;
    let r = rows[row];
    if (r.length < col) r = r + ' '.repeat(col - r.length);
    rows[row] = r.slice(0, col) + s + r.slice(col + s.length);
  };
  for (const l of page.lines) {
    const s = pageLineText(l);
    const cols = charsFor(l.width);
    let col = Math.round(l.x * 10);
    if (l.align === 'center') col += Math.floor((cols - s.length) / 2);
    else if (l.align === 'right') col += cols - s.length;
    put(l.slot, Math.max(0, col), s);
    if (l.sceneNumber) {
      put(l.slot, Math.round(layout.format.page.sceneNumberLeftX * 10), l.sceneNumber);
    }
    if (l.revised) put(l.slot, Math.round(layout.format.page.revisionMarkX * 10), '*');
  }
  let out = rows.map((r) => r.replace(/\s+$/, '')).join('\n').replace(/\n+$/, '');
  if (opts.header) out = `${' '.repeat(70)}${page.index === 0 ? '' : page.label + '.'}`.replace(/\s+$/, '') + '\n\n' + out;
  return out;
}
