import { PDFDocument, rgb, type PDFFont, type PDFImage } from '@cantoo/pdf-lib';
import fontkit from '@cantoo/fontkit';
import { gunzipSync } from 'fflate';
import { shotPdfFonts, type Shot } from '@inkwell/shared/modules/shot-list';
import { summarizeStoryboard, type Frame, type StoryboardGroup } from './storyboard.js';

export type StoryboardLayout = 2 | 4 | 6;
export interface StoryboardPdfImage {
  bytes: Uint8Array;
  mime: 'image/png' | 'image/jpeg';
}
export interface StoryboardPdfOptions {
  layout?: StoryboardLayout;
  paper?: 'A4' | 'Letter';
  generatedAt?: Date;
  filters?: string;
  images?: ReadonlyMap<string, StoryboardPdfImage | null>;
  pendingFrames?: ReadonlyMap<string, string> | ReadonlySet<string>;
}

type Glyph = { text: string; font: PDFFont };
function appendGlyph(line: Glyph[], glyph: Glyph) {
  const last = line.at(-1);
  if (last?.font === glyph.font) last.text += glyph.text;
  else line.push({ ...glyph });
}
function mergeGlyphs(items: readonly Glyph[]): Glyph[] {
  const merged: Glyph[] = [];
  for (const glyph of items) appendGlyph(merged, glyph);
  return merged;
}
function wrap(glyphs: readonly Glyph[], width: number, size: number) {
  const lines: Glyph[][] = [];
  let line: Glyph[] = [], used = 0;
  let i = 0;
  while (i < glyphs.length) {
    const glyph = glyphs[i];
    if (glyph.text === '\n') {
      lines.push(mergeGlyphs(line));
      line = [];
      used = 0;
      i++;
      continue;
    }
    if (glyph.text !== ' ') {
      let end = i;
      let tokenWidth = 0;
      while (end < glyphs.length && glyphs[end].text !== ' ' && glyphs[end].text !== '\n') {
        tokenWidth += glyphs[end].font.widthOfTextAtSize(glyphs[end].text, size);
        end++;
      }
      if (line.length && used + tokenWidth > width && tokenWidth <= width) {
        while (line.length && line.at(-1)!.text === ' ') line.pop();
        lines.push(mergeGlyphs(line));
        line = [];
        used = 0;
      }
      if (used + tokenWidth <= width) {
        for (let k = i; k < end; k++) line.push(glyphs[k]);
        used += tokenWidth;
        i = end;
        continue;
      }
    }
    const next = glyph.font.widthOfTextAtSize(glyph.text, size);
    if (line.length && used + next > width) {
      while (line.length && line.at(-1)!.text === ' ') line.pop();
      lines.push(mergeGlyphs(line));
      line = [];
      used = 0;
      if (glyph.text === ' ') { i++; continue; }
    }
    line.push(glyph);
    used += next;
    i++;
  }
  lines.push(mergeGlyphs(line));
  return lines;
}

type Cell =
  | { kind: 'empty-shot'; shot: Shot }
  | { kind: 'frame'; shot: Shot; frame: Frame };

function frameHeadingPart(frame: Frame): string {
  if (frame.deleted) return 'Deleted frame';
  if (frame.incomplete) return 'Incomplete frame';
  return frame.ordinal > 0 ? `Frame ${frame.ordinal}` : 'Recovery frame';
}

function cellStatusParts(cell: Cell, pendingText: string | null): string[] {
  const parts: string[] = [];
  if (cell.shot.flags.length > 0) parts.push('Needs review');
  if (cell.kind === 'frame') {
    if (pendingText && cell.frame.assetId !== null) parts.push(pendingText);
    if (cell.frame.deleted) parts.push('Deleted frame');
    if (cell.frame.incomplete) parts.push('Incomplete frame');
    if (cell.frame.ownerStatus === 'deleted-shot') parts.push('Deleted shot');
    else if (cell.frame.ownerStatus === 'removed-source') parts.push('Shot removed from script');
    else if (cell.frame.ownerStatus === 'missing-shot') parts.push('Missing target shot');
    if (!cell.frame.active) parts.push('Recovery');
  } else if (!cell.shot.active) {
    if (cell.shot.deleted) parts.push('Deleted shot');
    else parts.push('Shot removed from script');
    parts.push('Recovery');
  }
  return parts;
}

export async function storyboardPdf(
  groups: readonly StoryboardGroup[],
  title: string,
  loadFont: (file: string) => Uint8Array | Promise<Uint8Array>,
  options: StoryboardPdfOptions = {},
): Promise<Uint8Array> {
  const layout: StoryboardLayout = options.layout === 2 || options.layout === 6 ? options.layout : 4;
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const font = await pdf.embedFont(await loadFont(shotPdfFonts.regular), { subset: false });
  const [width, height] = options.paper === 'Letter' ? [792, 612] : [841.89, 595.28];
  const margin = 32;
  const size = 8.5;
  const leading = 11;
  const created = (options.generatedAt ?? new Date()).toISOString();
  const pendingMap = options.pendingFrames instanceof Map ? options.pendingFrames : null;
  const pendingIds: ReadonlySet<string> | undefined = pendingMap
    ? new Set(pendingMap.keys())
    : options.pendingFrames instanceof Set
      ? options.pendingFrames
      : undefined;
  const pendingLabel = (frameId: string): string | null => {
    if (pendingMap) return pendingMap.has(frameId) ? (pendingMap.get(frameId) || 'Pending upload') : null;
    return pendingIds?.has(frameId) ? 'Pending upload' : null;
  };
  const summary = summarizeStoryboard(groups, { pendingFrameIds: pendingIds });
  const filterLabel = options.filters ?? 'Active storyboard';

  let pendingFrameCount = 0;
  let recoveryFrameCount = 0;
  let pendingRecoveryCount = 0;
  const cells: Cell[] = [];
  for (const group of groups) {
    if (group.frames.length === 0) cells.push({ kind: 'empty-shot', shot: group.shot });
    else {
      for (const frame of group.frames) {
        cells.push({ kind: 'frame', shot: group.shot, frame });
        const pending = pendingIds?.has(frame.id);
        if (!frame.active) {
          recoveryFrameCount++;
          if (pending) pendingRecoveryCount++;
        } else if (pending) pendingFrameCount++;
      }
    }
  }

  // Embed unique images first so glyph scanning only includes alt text that is actually rendered.
  const embeddedImages = new Map<string, PDFImage | null>();
  if (options.images) {
    for (const [assetId, entry] of options.images) {
      if (!entry) {
        embeddedImages.set(assetId, null);
        continue;
      }
      try {
        const img = entry.mime === 'image/jpeg'
          ? await pdf.embedJpg(entry.bytes)
          : await pdf.embedPng(entry.bytes);
        embeddedImages.set(assetId, img);
      } catch {
        embeddedImages.set(assetId, null);
      }
    }
  }

  // Collect all rendered text to embed only required fallback fonts.
  const allStrings: string[] = [title, filterLabel];
  for (const cell of cells) {
    const sceneHeading = cell.shot.scene?.heading ?? cell.shot.saved?.heading ?? 'Source unavailable';
    allStrings.push(cell.shot.label, cell.shot.title, sceneHeading);
    if (cell.kind === 'frame') {
      allStrings.push(cell.frame.caption);
      const pendingText = pendingLabel(cell.frame.id);
      if (pendingText) allStrings.push(pendingText);
      if (cell.frame.assetId !== null && !embeddedImages.get(cell.frame.assetId) && cell.frame.alt) {
        allStrings.push(cell.frame.alt);
      }
    }
  }
  const fonts = [{ font, coverage: new Set(font.getCharacterSet()) }];
  const remaining = new Set<number>();
  for (const value of allStrings) {
    for (const ch of value) {
      const code = ch.codePointAt(0)!;
      if (ch !== '\r' && ch !== '\n' && !fonts[0].coverage.has(code)) remaining.add(code);
    }
  }
  for (const file of [shotPdfFonts.alphabet, shotPdfFonts.cjk]) {
    if (!remaining.size) break;
    const bytes = await loadFont(file);
    const fallback = await pdf.embedFont(file.endsWith('.gz') ? gunzipSync(bytes) : bytes, { subset: true });
    const coverage = new Set(fallback.getCharacterSet());
    fonts.push({ font: fallback, coverage });
    for (const code of remaining) if (coverage.has(code)) remaining.delete(code);
  }

  let missingGlyph = false;
  function glyphs(value: string): Glyph[] {
    return Array.from(value.replaceAll('\r', ''), ch => {
      const code = ch.codePointAt(0)!;
      if (ch === '\n') return { text: ch, font };
      const face = fonts.find(candidate => candidate.coverage.has(code));
      if (face) return { text: ch, font: face.font };
      missingGlyph = true;
      return { text: '[U+' + code.toString(16).toUpperCase() + ']', font };
    });
  }

  // Pre-scan glyphs so missingGlyph is accurate for the first page header.
  const titleLines = wrap(glyphs(title || 'Storyboard'), width - margin * 2, 13).slice(0, 2);
  const filterLines = wrap(glyphs(filterLabel), width - margin * 2, size).slice(0, 2);
  for (const value of allStrings) glyphs(value);

  const shotText = summary.shotCount === 1 ? '1 shot' : `${summary.shotCount} shots`;
  const frameText = summary.frameCount === 1 ? '1 frame' : `${summary.frameCount} frames`;
  const emptyText = summary.emptyShotCount === 1 ? '1 empty shot' : `${summary.emptyShotCount} empty shots`;
  const summaryParts = [
    shotText,
    frameText,
    `${summary.blankFrameCount} blank`,
    ...(pendingFrameCount > 0 ? [`${pendingFrameCount} pending`] : []),
    emptyText,
    ...(recoveryFrameCount > 0 ? [`${recoveryFrameCount} recovery`] : []),
    ...(pendingRecoveryCount > 0 ? [`${pendingRecoveryCount} pending in recovery`] : []),
    created,
  ];
  const summaryLine = summaryParts.join(' / ');

  function drawLine(page: ReturnType<PDFDocument['addPage']>, line: Glyph[], x: number, y: number, fontSize: number) {
    let cursor = x;
    for (const run of line) {
      page.drawText(run.text, { x: cursor, y, size: fontSize, font: run.font, color: rgb(0.1, 0.1, 0.1) });
      cursor += run.font.widthOfTextAtSize(run.text, fontSize);
    }
  }

  function startPage(subtitle?: string) {
    const page = pdf.addPage([width, height]);
    let y = height - margin;
    for (const line of titleLines) {
      drawLine(page, line, margin, y, 13);
      y -= 16;
    }
    page.drawText(summaryLine, { x: margin, y, size, font, color: rgb(0.3, 0.3, 0.3) });
    y -= 12;
    for (const line of filterLines) {
      drawLine(page, line, margin, y, size);
      y -= 11;
    }
    if (missingGlyph) {
      page.drawText('Warning: Unsupported characters are shown as [U+...] code points.', { x: margin, y, size, font, color: rgb(0.45, 0.2, 0.1) });
      y -= 11;
    }
    if (subtitle) {
      page.drawText(subtitle, { x: margin, y, size: 10, font, color: rgb(0.15, 0.15, 0.15) });
      y -= 14;
    }
    return { page, contentTop: y - 4 };
  }

  if (cells.length === 0) {
    const { page, contentTop } = startPage();
    page.drawText('No active shots or frames.', { x: margin, y: contentTop - 16, size: 10, font, color: rgb(0.35, 0.35, 0.35) });
  } else {
    const cols = layout === 6 ? 3 : 2;
    const rows = layout === 2 ? 1 : 2;
    const gap = 14;
    const footerSpace = 24;

    for (let pageStart = 0; pageStart < cells.length; pageStart += layout) {
      const { page, contentTop } = startPage();
      const gridHeight = contentTop - (margin + footerSpace);
      const cellW = (width - margin * 2 - gap * (cols - 1)) / cols;
      const cellH = (gridHeight - gap * (rows - 1)) / rows;
      const batch = cells.slice(pageStart, pageStart + layout);
      const continuations: { heading: string; lines: Glyph[][] }[] = [];

      batch.forEach((cell, idx) => {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        const x = margin + col * (cellW + gap);
        const top = contentTop - row * (cellH + gap);
        const bottom = top - cellH;

        page.drawRectangle({
          x, y: bottom, width: cellW, height: cellH,
          borderWidth: 0.75, borderColor: rgb(0.65, 0.65, 0.65),
        });

        const pad = 7;
        const innerW = cellW - pad * 2;
        let cy = top - pad - 9;

        const sceneHeading = cell.shot.scene?.heading ?? cell.shot.saved?.heading ?? 'Source unavailable';
        const shotHeader = `${cell.shot.label || 'Shot'} ${cell.shot.title || 'Untitled'}`;
        const pendingText = cell.kind === 'frame' ? pendingLabel(cell.frame.id) : null;
        const statusParts = cellStatusParts(cell, pendingText);
        const framePart = cell.kind === 'frame' ? frameHeadingPart(cell.frame) : '';

        const headerLabel = cell.kind === 'empty-shot'
          ? `${shotHeader} (No frames)`
          : `${shotHeader} · ${framePart} (${cell.frame.id.slice(0, 8)})`;
        const headerLines = wrap(glyphs(headerLabel), innerW, size).slice(0, 2);
        for (const line of headerLines) {
          drawLine(page, line, x + pad, cy, size);
          cy -= leading;
        }
        const metaLine = [sceneHeading, ...statusParts].filter(Boolean).join(' · ');
        for (const line of wrap(glyphs(metaLine), innerW, 7.5).slice(0, 1)) {
          drawLine(page, line, x + pad, cy, 7.5);
          cy -= 10;
        }

        const captionReserve = cell.kind === 'empty-shot' ? 24 : Math.max(46, Math.min(110, cellH * 0.34));
        const imageTop = cy - 2;
        const imageBottom = bottom + pad + captionReserve;
        const imageH = Math.max(40, imageTop - imageBottom);
        const imageBoxX = x + pad;
        const imageBoxW = innerW;

        page.drawRectangle({
          x: imageBoxX, y: imageBottom, width: imageBoxW, height: imageH,
          borderWidth: 0.5, borderColor: rgb(0.78, 0.78, 0.78),
          color: rgb(0.96, 0.96, 0.96),
        });

        const drawPlaceholder = (text: string) => {
          const wrapped = wrap(glyphs(text), imageBoxW - 12, size).slice(0, 3);
          let py = imageBottom + imageH / 2 + ((wrapped.length - 1) * leading) / 2 - 3;
          for (const line of wrapped) {
            drawLine(page, line, imageBoxX + 6, py, size);
            py -= leading;
          }
        };

        if (cell.kind === 'empty-shot') {
          drawPlaceholder('No frames yet — missing coverage');
        } else if (cell.frame.assetId === null) {
          drawPlaceholder(pendingText ?? 'Blank frame');
        } else {
          const img = embeddedImages.get(cell.frame.assetId);
          if (img) {
            // Preserve aspect ratio without cropping.
            const scale = Math.min(imageBoxW / img.width, imageH / img.height);
            const drawW = img.width * scale;
            const drawH = img.height * scale;
            const drawX = imageBoxX + (imageBoxW - drawW) / 2;
            const drawY = imageBottom + (imageH - drawH) / 2;
            page.drawImage(img, { x: drawX, y: drawY, width: drawW, height: drawH });
          } else {
            const altSuffix = cell.frame.alt ? ` (${cell.frame.alt})` : '';
            drawPlaceholder(`Unavailable image${altSuffix}`);
          }
        }

        if (cell.kind === 'frame') {
          const captionTop = imageBottom - 10;
          const captionLines = cell.frame.caption
            ? wrap(glyphs(cell.frame.caption), innerW, size)
            : [glyphs('No caption')];
          const maxLines = Math.max(1, Math.floor((captionTop - (bottom + pad)) / leading));
          const overflows = captionLines.length > maxLines;
          const visibleCount = overflows ? Math.max(1, maxLines - 1) : captionLines.length;
          let capY = captionTop;
          for (let i = 0; i < visibleCount; i++) {
            drawLine(page, captionLines[i], x + pad, capY, size);
            capY -= leading;
          }
          if (overflows) {
            page.drawText('(continued on next page)', { x: x + pad, y: capY, size: 7.5, font, color: rgb(0.4, 0.4, 0.4) });
            continuations.push({
              heading: `${cell.shot.label || 'Shot'} · ${framePart} (${cell.frame.id.slice(0, 8)}) continued`,
              lines: captionLines.slice(visibleCount),
            });
          }
        }
      });

      // Render labelled continuation pages for any overflowing captions so nothing is ever truncated.
      if (continuations.length > 0) {
        let cont = startPage('Caption continuations');
        let y = cont.contentTop - 4;
        for (const item of continuations) {
          if (y < margin + footerSpace + leading * 3) {
            cont = startPage('Caption continuations');
            y = cont.contentTop - 4;
          }
          for (const hLine of wrap(glyphs(item.heading), width - margin * 2, 9.5)) {
            drawLine(cont.page, hLine, margin, y, 9.5);
            y -= 13;
          }
          for (const line of item.lines) {
            if (y < margin + footerSpace + leading) {
              cont = startPage('Caption continuations');
              y = cont.contentTop - 4;
              for (const hLine of wrap(glyphs(item.heading), width - margin * 2, 9.5)) {
                drawLine(cont.page, hLine, margin, y, 9.5);
                y -= 13;
              }
            }
            drawLine(cont.page, line, margin, y, size);
            y -= leading;
          }
          y -= 10;
        }
      }
    }
  }

  const totalPages = pdf.getPageCount();
  pdf.getPages().forEach((p, index) => {
    p.drawText(`${index + 1} / ${totalPages}`, { x: width - margin - 40, y: 20, size, font, color: rgb(0.35, 0.35, 0.35) });
  });
  pdf.setTitle(title || 'Storyboard');
  return pdf.save();
}
