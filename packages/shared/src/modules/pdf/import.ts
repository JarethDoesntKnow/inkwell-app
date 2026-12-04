import { type Block, type Line, type ScriptDoc, type TitlePage, emptyDoc, newId } from '../../model.js';
import { actionMargin, classifyLayout, type LayoutLine } from '../formatting/index.js';

/** A positioned text item as produced by pdf.js getTextContent(). */
export interface PdfTextItem {
  page: number;
  /** x, y in PDF points (origin bottom-left). */
  x: number;
  y: number;
  str: string;
  width?: number;
  bold?: boolean;
  italic?: boolean;
}

/**
 * Best-effort PDF import: group text items into visual lines, measure their
 * indentation and classify them into screenplay elements. Page headers
 * (page numbers, revision labels) and margin scene numbers are dropped.
 */
const IN = 72;
const itemEnd = (i: PdfTextItem) => i.x + (i.width ?? i.str.length * 7.2);

/** Join the items of one visual row into text, keeping word gaps. */
function rowText(content: PdfTextItem[]): string {
  let text = '';
  let lastEnd = content[0].x;
  for (const it of content) {
    const gap = it.x - lastEnd;
    if (text && gap > 3 && !text.endsWith(' ') && !it.str.startsWith(' ')) text += ' '.repeat(Math.max(1, Math.round(gap / 7.2)));
    text += it.str;
    lastEnd = itemEnd(it);
  }
  return text;
}

/** Split a row into runs of items separated by wide horizontal gaps. */
function segments(items: PdfTextItem[], minGap: number): PdfTextItem[][] {
  const out: PdfTextItem[][] = [];
  for (const it of items) {
    const cur = out[out.length - 1];
    if (cur && it.x - itemEnd(cur[cur.length - 1]) < minGap) cur.push(it);
    else out.push([it]);
  }
  return out;
}

const isCue = (s: string) => s.length > 0 && s.length < 40 && s === s.toUpperCase() && /[A-Z]/.test(s) && !/[.!?]$/.test(s.replace(/\s*\(CONT'D\)$/i, ''));

type Entry = { line: LayoutLine } | { dual: [LayoutLine[], LayoutLine[]] };

/**
 * Best-effort PDF import: group text items into visual lines, measure their
 * indentation and classify them into screenplay elements. Page headers
 * (page numbers, revision labels) and margin scene numbers are dropped.
 * Centred lines, lyrics (italic lines at the dialogue margin) and dual
 * dialogue (two speeches side by side) are recognised from their geometry.
 */
export function pdfItemsToDoc(items: PdfTextItem[], pageHeight = 792, opts: { genId?: () => string } = {}): ScriptDoc {
  const gen = opts.genId || (() => newId());
  const byPage = new Map<number, PdfTextItem[]>();
  for (const it of items) {
    if (!it.str.trim()) continue;
    (byPage.get(it.page) || byPage.set(it.page, []).get(it.page)!).push(it);
  }
  const entries: Entry[] = [];
  const pages = [...byPage.keys()].sort((a, b) => a - b);
  let titlePage: TitlePage | null = null;
  for (const pn of pages) {
    const its = byPage.get(pn)!;
    // group by baseline (within 2pt)
    its.sort((a, b) => b.y - a.y || a.x - b.x);
    const rows: { y: number; items: PdfTextItem[] }[] = [];
    for (const it of its) {
      const r = rows.find((r) => Math.abs(r.y - it.y) < 2);
      if (r) r.items.push(it);
      else rows.push({ y: it.y, items: [it] });
    }
    rows.sort((a, b) => b.y - a.y);
    for (const r of rows) r.items.sort((a, b) => a.x - b.x);
    // body region: below the header (0.75in from top) and above the bottom 0.4in
    const body = rows.filter((r) => r.y < pageHeight - 0.75 * IN && r.y > 0.4 * IN);
    // title page detection: first page with few lines and no INT./EXT.
    if (pn === pages[0] && body.length < 25 && !body.some((r) => /^(INT|EXT)[. ]/.test(rowText(r.items).trim()))) {
      titlePage = readTitlePage(body);
      continue;
    }
    // drop margin scene numbers (left of 1.2in or right of 7.3in, short) and revision marks
    const content = body
      .map((r) => ({ y: r.y, items: r.items.filter((i) => !(/^\d+[A-Z]*\.?$/.test(i.str.trim()) && (i.x < 1.2 * IN || i.x > 7.3 * IN)) && !(i.str.trim() === '*' && i.x > 7.3 * IN)) }))
      .filter((r) => r.items.length);
    let prevY: number | null = null;
    for (let ri = 0; ri < content.length; ri++) {
      const r = content[ri];
      const gap = prevY == null ? 0 : Math.max(0, Math.round((prevY - r.y) / 12) - 1);
      // dual dialogue: two cues side by side, one in each half of the page
      const halves = [r.items.filter((i) => i.x < 4.45 * IN), r.items.filter((i) => i.x >= 4.45 * IN)];
      if (halves[0].length && halves[1].length && halves[0][0].x > 2 * IN && halves[1][0].x > 5 * IN && isCue(rowText(halves[0]).trim()) && isCue(rowText(halves[1]).trim())) {
        const cols: [LayoutLine[], LayoutLine[]] = [[], []];
        let y = r.y;
        let rj = ri;
        for (; rj < content.length; rj++) {
          const row = content[rj];
          if (rj > ri && y - row.y > 14) break;
          y = row.y;
          [row.items.filter((i) => i.x < 4.45 * IN), row.items.filter((i) => i.x >= 4.45 * IN)].forEach((part, ci) => {
            if (!part.length) return;
            // map the column onto the normal dialogue indents
            const x = part[0].x / IN - (ci === 0 ? 1.5 : 4.6) + 2.7;
            cols[ci].push({ x, text: rowText(part), gapBefore: cols[ci].length ? 0 : 1, bold: part.every((c) => c.bold), italic: part.every((c) => c.italic) });
          });
        }
        entries.push({ dual: cols });
        prevY = content[rj - 1].y;
        ri = rj - 1;
        continue;
      }
      prevY = r.y;
      const last = r.items[r.items.length - 1];
      // wide gaps inside a row are collapsed
      entries.push({ line: { x: r.items[0].x / IN, xEnd: itemEnd(last) / IN, text: rowText(r.items).replace(/\s{6,}/g, ' '), gapBefore: gap, bold: r.items.every((c) => c.bold), italic: r.items.every((c) => c.italic) } });
    }
    entries.push({ line: { x: 0, text: '', gapBefore: 0, pageBreak: true } });
  }
  const doc = emptyDoc();
  const flat = entries.flatMap((e) => ('line' in e ? [e.line] : []));
  const base = actionMargin(flat);
  const blocks: Block[] = [];
  let chunk: LayoutLine[] = [];
  const flush = () => {
    if (chunk.length) blocks.push(...classifyLayout(chunk, { genId: gen, base }));
    chunk = [];
  };
  for (const e of entries) {
    if ('line' in e) {
      chunk.push(e.line);
      continue;
    }
    flush();
    const columns = e.dual.map((c) => classifyLayout(c, { genId: gen, base: 1.5 }).filter((b): b is Line => b.kind === 'line'));
    blocks.push({ kind: 'columns', id: gen(), variant: 'dual', columns });
  }
  flush();
  doc.blocks = blocks;
  if (titlePage) doc.meta.titlePage = titlePage;
  if (doc.blocks.some((b) => b.kind === 'line' && b.sceneNumber)) doc.meta.sceneNumbers = { show: true, locked: true };
  return doc;
}

/**
 * Title page: centred lines are title, credit and authors (then source and
 * notes); text at the bottom left is the contact block and text at the right
 * is the draft date.
 */
function readTitlePage(rows: { y: number; items: PdfTextItem[] }[]): TitlePage | null {
  const centred: string[] = [];
  const left: string[] = [];
  const right: string[] = [];
  for (const r of rows)
    for (const seg of segments(r.items, 0.75 * IN)) {
      const text = rowText(seg).trim();
      if (!text) continue;
      const mid = (seg[0].x + itemEnd(seg[seg.length - 1])) / 2 / IN;
      if (Math.abs(mid - 4.25) < 0.3) centred.push(text);
      else if (seg[0].x < 3 * IN) left.push(text);
      else right.push(text);
    }
  if (!centred.length && !left.length && !right.length) return null;
  const tp: TitlePage = {};
  if (centred[0]) tp.title = centred[0];
  if (centred.length === 2) tp.authors = centred[1];
  else if (centred.length > 2) {
    tp.credit = centred[1];
    tp.authors = centred[2];
    if (centred.length > 3) tp.notes = centred.slice(3).join('\n');
  }
  if (left.length) tp.contact = left.join('\n');
  if (right.length) tp.draftDate = right.join('\n');
  return tp;
}
