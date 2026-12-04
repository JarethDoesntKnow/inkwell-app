import { type PDFDocument, type PDFFont } from '@cantoo/pdf-lib';
import { gunzipSync } from 'fflate';

export const productionPdfFonts = {
  regular: 'CourierPrime-Regular.ttf',
  alphabet: 'InkwellShotLatin.ttf',
  cjk: 'InkwellShotSans.ttf.gz',
};

export type Glyph = { text: string; font: PDFFont };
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
export function wrapProductionGlyphs(glyphs: readonly Glyph[], width: number, size: number) {
  const lines: Glyph[][] = [];
  let line: Glyph[] = [], used = 0;
  let i = 0, longTokenEnd = 0;
  while (i < glyphs.length) {
    const glyph = glyphs[i];
    if (glyph.text === '\n') {
      lines.push(mergeGlyphs(line));
      line = [];
      used = 0;
      i++;
      continue;
    }
    // Group contiguous non-whitespace Latin/word characters so titles and notes wrap cleanly at
    // spaces rather than splitting words mid-word; fall back to character wrapping if a single
    // token is wider than the line.
    if (glyph.text !== ' ' && i >= longTokenEnd) {
      let end = i;
      let tokenWidth = 0;
      while (end < glyphs.length && glyphs[end].text !== ' ' && glyphs[end].text !== '\n') {
        tokenWidth += glyphs[end].font.widthOfTextAtSize(glyphs[end].text, size);
        end++;
      }
      if (tokenWidth > width) longTokenEnd = end;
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

export async function productionGlyphs(pdf: PDFDocument, font: PDFFont, values: readonly string[], loadFont: (file: string) => Uint8Array | Promise<Uint8Array>) {
  const fonts = [{ font, coverage: new Set(font.getCharacterSet()) }];
  const remaining = new Set<number>();
  for (const value of values) {
    for (const character of value) {
      const code = character.codePointAt(0)!;
      if (character !== '\r' && character !== '\n' && !fonts[0].coverage.has(code)) remaining.add(code);
    }
  }
  for (const file of [productionPdfFonts.alphabet, productionPdfFonts.cjk]) {
    if (!remaining.size) break;
    const bytes = await loadFont(file);
    const fallback = await pdf.embedFont(file.endsWith('.gz') ? gunzipSync(bytes) : bytes, { subset: true });
    const coverage = new Set(fallback.getCharacterSet());
    fonts.push({ font: fallback, coverage });
    for (const code of remaining) if (coverage.has(code)) remaining.delete(code);
  }
  let missing = false;
  function glyphs(value: string): Glyph[] {
    return Array.from(value.replaceAll('\r', ''), character => {
      const code = character.codePointAt(0)!;
      if (character === '\n') return { text: character, font };
      const face = fonts.find(candidate => candidate.coverage.has(code));
      if (face) return { text: character, font: face.font };
      missing = true;
      return { text: '[U+' + code.toString(16).toUpperCase() + ']', font };
    });
  }
  return { glyphs, get missing() { return missing; } };
}
