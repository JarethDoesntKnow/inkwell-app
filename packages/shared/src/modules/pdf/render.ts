/**
 * PDF export. Renders the shared pagination output with Courier Prime
 * embedded, so the PDF breaks exactly where the on-screen page view does.
 *
 * Uses @cantoo/pdf-lib (a maintained pdf-lib fork with the same API that
 * adds AES-256 encryption) for password protection.
 */
import { PDFDocument, StandardFonts, degrees, rgb, type PDFFont, type PDFPage } from '@cantoo/pdf-lib';
import fontkit from '@cantoo/fontkit';
import type { ScriptDoc, TextRun } from '../../model.js';
import { paginate, type Layout, type PageLine } from '../pagination/index.js';
import { PT_PER_INCH } from '../formatting/index.js';
import { revisionDateLabel } from '@inkwell/shared/kernel';

export interface FontSet {
  regular: Uint8Array;
  bold: Uint8Array;
  italic: Uint8Array;
  boldItalic: Uint8Array;
}

export interface PdfComment {
  lineId: string;
  author: string;
  text: string;
  quote?: string;
  replies?: { author: string; text: string }[];
}

export interface PdfOptions {
  fonts?: FontSet;
  /** Print notes, sections and synopses inline and append comments. */
  includeNotes?: boolean;
  comments?: PdfComment[];
  /** Diagonal watermark text (e.g. recipient name). */
  watermark?: string;
  /** Password needed to open the PDF. */
  password?: string;
  ownerPassword?: string;
  /** Include the title page (default true when the doc has one). */
  titlePage?: boolean;
  /** Fixed dates for reproducible output. */
  date?: Date;
  /** Restrict to a page range (labels or indices). */
  pages?: number[];
}

const BLACK = rgb(0, 0, 0);
const GREY = rgb(0.35, 0.35, 0.35);

interface Fonts {
  r: PDFFont;
  b: PDFFont;
  i: PDFFont;
  bi: PDFFont;
}

function pick(f: Fonts, bold?: boolean, italic?: boolean): PDFFont {
  return bold && italic ? f.bi : bold ? f.b : italic ? f.i : f.r;
}

/** Replace characters the embedded font cannot encode. */
function safe(font: PDFFont, s: string): string {
  try {
    font.encodeText(s);
    return s;
  } catch {
    let o = '';
    for (const ch of s) {
      try {
        font.encodeText(ch);
        o += ch;
      } catch {
        o += '?';
      }
    }
    return o;
  }
}

export async function exportPdf(doc: ScriptDoc, opts: PdfOptions = {}): Promise<Uint8Array> {
  const layout = paginate(doc, { includeNonPrinting: opts.includeNotes });
  return renderPdf(doc, layout, opts);
}

export async function renderPdf(doc: ScriptDoc, layout: Layout, opts: PdfOptions = {}): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const date = opts.date || new Date();
  pdf.setCreationDate(date);
  pdf.setModificationDate(date);
  pdf.setProducer('Inkwell');
  pdf.setCreator('Inkwell');
  pdf.setTitle(doc.meta.titlePage?.title || 'Untitled');
  if (doc.meta.titlePage?.authors) pdf.setAuthor(doc.meta.titlePage.authors.replace(/\n/g, ', '));
  let fonts: Fonts;
  if (opts.fonts) {
    pdf.registerFontkit(fontkit);
    fonts = {
      r: await pdf.embedFont(opts.fonts.regular, { subset: false }),
      b: await pdf.embedFont(opts.fonts.bold, { subset: false }),
      i: await pdf.embedFont(opts.fonts.italic, { subset: false }),
      bi: await pdf.embedFont(opts.fonts.boldItalic, { subset: false }),
    };
  } else {
    fonts = {
      r: await pdf.embedFont(StandardFonts.Courier),
      b: await pdf.embedFont(StandardFonts.CourierBold),
      i: await pdf.embedFont(StandardFonts.CourierOblique),
      bi: await pdf.embedFont(StandardFonts.CourierBoldOblique),
    };
  }
  const f = layout.format;
  const W = f.page.pageWidth * PT_PER_INCH;
  const H = f.page.pageHeight * PT_PER_INCH;
  const size = 12;
  const revs = doc.meta.revisions?.drafts || [];
  const revById = new Map(revs.map((r) => [r.id, r]));

  const text = (page: PDFPage, s: string, x: number, y: number, font: PDFFont, color = BLACK) => {
    if (!s) return 0;
    const t = safe(font, s);
    page.drawText(t, { x, y, size, font, color });
    return font.widthOfTextAtSize(t, size);
  };

  const watermark = (page: PDFPage) => {
    if (!opts.watermark) return;
    const wsize = 54;
    const t = safe(fonts.b, opts.watermark.toUpperCase());
    const tw = fonts.b.widthOfTextAtSize(t, wsize);
    const ang = Math.atan2(H, W);
    const cx = W / 2 - (Math.cos(ang) * tw) / 2;
    const cy = H / 2 - (Math.sin(ang) * tw) / 2;
    page.drawText(t, { x: cx, y: cy, size: wsize, font: fonts.b, color: rgb(0.6, 0.6, 0.6), opacity: 0.18, rotate: degrees((ang * 180) / Math.PI) });
  };

  // Title page
  const tp = doc.meta.titlePage || {};
  if (opts.titlePage !== false && (tp.title || tp.authors)) {
    const page = pdf.addPage([W, H]);
    const centerLine = (s: string, yIn: number, font = fonts.r) => {
      const t = safe(font, s);
      const w = font.widthOfTextAtSize(t, size);
      page.drawText(t, { x: (W - w) / 2, y: H - yIn * PT_PER_INCH, size, font });
    };
    let y = 3.5;
    for (const l of (tp.title || '').split('\n')) {
      centerLine(l.toUpperCase(), y, fonts.r);
      y += 1 / 6;
    }
    y += 4 / 6;
    if (tp.credit) {
      centerLine(tp.credit, y);
      y += 2 / 6;
    }
    for (const l of (tp.authors || '').split('\n').filter(Boolean)) {
      centerLine(l, y);
      y += 1 / 6;
    }
    if (tp.source) {
      y += 3 / 6;
      for (const l of tp.source.split('\n')) {
        centerLine(l, y);
        y += 1 / 6;
      }
    }
    if (tp.notes) {
      y += 3 / 6;
      for (const l of tp.notes.split('\n')) {
        centerLine(l, y);
        y += 1 / 6;
      }
    }
    const bottomLeft = [...(tp.contact ? tp.contact.split('\n') : []), ...(tp.copyright ? [tp.copyright] : [])];
    let by = 10.0 - bottomLeft.length / 6;
    for (const l of bottomLeft) {
      text(page, l, 1.5 * PT_PER_INCH, H - by * PT_PER_INCH, fonts.r);
      by += 1 / 6;
    }
    if (tp.draftDate) {
      const t = safe(fonts.r, tp.draftDate);
      const w = fonts.r.widthOfTextAtSize(t, size);
      page.drawText(t, { x: 7.5 * PT_PER_INCH - w, y: H - (10.0 - 1 / 6) * PT_PER_INCH, size, font: fonts.r });
    }
    watermark(page);
  }

  const showNums = doc.meta.sceneNumbers?.show !== false && f.sceneNumberSide !== 'none';
  const mark = doc.meta.revisions?.mark || '*';
  const lastRev = revs[revs.length - 1];
  const notesForPage: { label: string; items: PdfComment[] }[] = [];
  const commentsByLine = new Map<string, PdfComment[]>();
  for (const c of opts.comments || []) commentsByLine.set(c.lineId, [...(commentsByLine.get(c.lineId) || []), c]);

  layout.pages.forEach((p, pi) => {
    if (opts.pages && !opts.pages.includes(pi)) return;
    const page = pdf.addPage([W, H]);
    // header: revision label and page number
    const headerY = H - f.page.headerY * PT_PER_INCH - 9;
    const showNumber = pi > 0 || f.firstPageNumber;
    let numLeft = f.page.pageNumberRight * PT_PER_INCH;
    if (showNumber) {
      const label = `${p.label}.`;
      const w = fonts.r.widthOfTextAtSize(label, size);
      numLeft -= w;
      page.drawText(label, { x: numLeft, y: headerY, size, font: fonts.r });
    }
    const pageRev = p.revisions.map((id) => revById.get(id)).filter(Boolean).sort((a, b) => revs.indexOf(a!) - revs.indexOf(b!)).pop() || (doc.meta.revisions?.headerAllPages ? lastRev : undefined);
    if (pageRev) {
      const label = `${pageRev.name}${pageRev.date ? ' ' + fmtDate(pageRev.date) : ''}`;
      const t = safe(fonts.r, label);
      const w = fonts.r.widthOfTextAtSize(t, size);
      page.drawText(t, { x: numLeft - w - 3 * 7.2, y: headerY, size, font: fonts.r });
    }

    for (const l of p.lines) drawLine(page, l);
    // comments for "PDF with notes"
    if (opts.includeNotes && commentsByLine.size) {
      const items: PdfComment[] = [];
      const seen = new Set<string>();
      for (const l of p.lines) {
        if (seen.has(l.lineId)) continue;
        seen.add(l.lineId);
        for (const c of commentsByLine.get(l.lineId) || []) items.push(c);
      }
      if (items.length) {
        notesForPage.push({ label: p.label, items });
        // margin marker
        items.forEach((_, k) => {
          const line = p.lines.find((l) => l.lineId === items[k].lineId);
          if (!line) return;
          const y = H - (f.page.marginTop + line.slot / 6) * PT_PER_INCH - 9;
          page.drawText(`[${notesForPage.reduce((a, n) => a + n.items.length, 0) - items.length + k + 1}]`, { x: 0.25 * PT_PER_INCH, y, size: 9, font: fonts.r, color: GREY });
        });
      }
    }
    watermark(page);
  });

  if (opts.includeNotes && notesForPage.length) {
    let page = pdf.addPage([W, H]);
    let y = 1;
    let n = 0;
    const put = (s: string, font = fonts.r, indent = 0) => {
      for (const chunk of wrap(s, 64 - indent)) {
        if (y > 10) {
          watermark(page);
          page = pdf.addPage([W, H]);
          y = 1;
        }
        text(page, chunk, (1.0 + indent / 10) * PT_PER_INCH, H - y * PT_PER_INCH - 9, font);
        y += 1 / 6;
      }
    };
    put('NOTES', fonts.b);
    y += 1 / 6;
    for (const np of notesForPage) {
      for (const c of np.items) {
        n++;
        put(`[${n}] Page ${np.label} - ${c.author}${c.quote ? `: "${c.quote}"` : ''}`, fonts.b);
        put(c.text, fonts.r, 4);
        for (const r of c.replies || []) put(`${r.author}: ${r.text}`, fonts.i, 6);
        y += 1 / 6;
      }
    }
    watermark(page);
  }

  if (opts.password || opts.ownerPassword) {
    pdf.encrypt({
      userPassword: opts.password || '',
      ownerPassword: opts.ownerPassword || opts.password || '',
      permissions: { printing: 'highResolution', modifying: false, copying: false, annotating: true, fillingForms: true, contentAccessibility: true, documentAssembly: false },
    });
  }
  return pdf.save({ useObjectStreams: false });

  function drawLine(page: PDFPage, l: PageLine) {
    const y = H - (f.page.marginTop + l.slot / 6) * PT_PER_INCH - 9;
    const runs: TextRun[] = l.runs.filter((r) => !r.del && r.text);
    let width = 0;
    for (const r of runs) width += pick(fonts, r.bold || l.bold, r.italic || l.italic).widthOfTextAtSize(safe(fonts.r, r.text), size);
    const boxW = l.width * PT_PER_INCH;
    let x = l.x * PT_PER_INCH;
    if (l.align === 'center') x += (boxW - width) / 2;
    else if (l.align === 'right') x += boxW - width;
    const color = l.nonPrinting ? GREY : BLACK;
    for (const r of runs) {
      const font = pick(fonts, r.bold || l.bold, r.italic || l.italic || l.nonPrinting);
      const w = text(page, r.text, x, y, font, color);
      if (r.underline || l.underline) page.drawLine({ start: { x, y: y - 1.5 }, end: { x: x + w, y: y - 1.5 }, thickness: 0.6, color });
      x += w;
    }
    if (l.sceneNumber && showNums) {
      const side = f.sceneNumberSide;
      if (side === 'left' || side === 'both') page.drawText(l.sceneNumber, { x: f.page.sceneNumberLeftX * PT_PER_INCH, y, size, font: fonts.r });
      if (side === 'right' || side === 'both') {
        const w = fonts.r.widthOfTextAtSize(l.sceneNumber, size);
        page.drawText(l.sceneNumber, { x: f.page.sceneNumberRightX * PT_PER_INCH - w, y, size, font: fonts.r });
      }
    }
    if (l.revised) page.drawText(safe(fonts.r, mark), { x: f.page.revisionMarkX * PT_PER_INCH, y, size, font: fonts.r });
  }
}

const fmtDate = revisionDateLabel;

function wrap(s: string, cols: number): string[] {
  const out: string[] = [];
  for (const para of s.split('\n')) {
    let line = '';
    for (const w of para.split(/\s+/)) {
      if (line && (line + ' ' + w).length > cols) {
        out.push(line);
        line = w;
      } else line = line ? line + ' ' + w : w;
    }
    out.push(line);
  }
  return out;
}
