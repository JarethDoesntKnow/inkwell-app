import { PDFDocument, rgb } from '@cantoo/pdf-lib';
import fontkit from '@cantoo/fontkit';
import { productionPdfFonts as shotPdfFonts, productionGlyphs, wrapProductionGlyphs as wrap, type Glyph } from '../../production/pdfText.js';
export { shotPdfFonts };
import { summarizeShots, type Shot } from './shots.js';

export async function shotsPdf(shots: readonly Shot[], title: string, loadFont: (file: string) => Uint8Array | Promise<Uint8Array>, options: {
  paper?: 'A4' | 'Letter'; generatedAt?: Date; filters?: string;
} = {}) {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const font = await pdf.embedFont(await loadFont(shotPdfFonts.regular), { subset: false });
  const [width, height] = options.paper === 'Letter' ? [792, 612] : [841.89, 595.28];
  const margin = 34, size = 9, leading = 12;
  const headings = ['Shot', 'Scene / title', 'Camera / equipment', 'Minutes', 'Notes / review'];
  const columns = [57, 175, 156, 52, width - 2 * margin - 440];
  const activeShots = shots.filter(shot => shot.active);
  const recoveryCount = shots.length - activeShots.length;
  const totals = summarizeShots(activeShots);
  const created = (options.generatedAt ?? new Date()).toISOString();
  let page = pdf.addPage([width, height]);
  let y = height - margin;
  const filterLabel = options.filters ?? 'Active shots';
  const values = shots.map(shot => [
      shot.label + '\n' + shot.id.slice(0, 8),
      [shot.scene?.heading ?? shot.saved?.heading, shot.title || 'Untitled'].filter(Boolean).join('\n'),
      [shot.size, shot.angle, shot.movement, shot.lensMm === null ? '' : shot.lensMm + ' mm', ...shot.equipment].filter(Boolean).join(' / '),
      shot.estimatedMinutes === null ? 'Unknown' : String(shot.estimatedMinutes),
      [shot.notes, ...shot.flags, !shot.active ? 'Recovery' : '', shot.images.length ? `${shot.images.length} reference ${shot.images.length === 1 ? 'image' : 'images'}` : ''].filter(Boolean).join('\n'),
  ]);

  const text = await productionGlyphs(pdf, font, [title, filterLabel, ...values.flat()], loadFont);
  const { glyphs } = text;
  const titleLines = wrap(glyphs(title), width - margin * 2, 14).slice(0, 4);
  const filters = wrap(glyphs(filterLabel), width - 2 * margin, size).slice(0, 3);
  const rows = values.map(row => row.map((value, index) => wrap(glyphs(value), columns[index] - 8, size)));
  function draw(line: Glyph[], x: number, size: number) {
    for (const run of line) {
      page.drawText(run.text, { x, y, size, font: run.font });
      x += run.font.widthOfTextAtSize(run.text, size);
    }
  }
  function header() {
    for (const line of titleLines) {
      draw(line, margin, 14);
      y -= 17;
    }
    y -= 2;
    const shotCount = activeShots.length === 1 ? '1 shot' : activeShots.length + ' shots';
    const recoverySuffix = recoveryCount > 0 ? ' / ' + recoveryCount + ' recovery' : '';
    page.drawText(shotCount + ' / ' + totals.minutes + ' min / ' + totals.unknown + ' unestimated' + recoverySuffix + ' / ' + created, { x: margin, y, size, font });
    y -= 13;
    if (text.missing) {
      page.drawText('Warning: Unsupported characters are shown as [U+...] code points.', { x: margin, y, size, font });
      y -= leading;
    }
    for (const line of filters) {
      draw(line, margin, size);
      y -= 12;
    }
    let x = margin;
    headings.forEach((label, index) => {
      page.drawText(label, { x, y, size, font });
      x += columns[index];
    });
    y -= leading;
  }
  header();
  for (const [index, shot] of shots.entries()) {
    const lines = rows[index];
    const count = Math.max(...lines.map(cell => cell.length));
    for (let line = 0; line < count; line++) {
      if (y < margin + leading * 2) {
        page = pdf.addPage([width, height]);
        y = height - margin;
        header();
        if (line) { draw(wrap(glyphs(shot.label + ' continued'), width - margin * 2, size)[0], margin, size); y -= leading; }
      }
      let x = margin;
      for (let cell = 0; cell < lines.length; cell++) {
        const runs = lines[cell][line];
        if (runs) draw(runs, x, size);
        x += columns[cell];
      }
      y -= leading;
    }
    page.drawLine({ start: { x: margin, y: y + 4 }, end: { x: width - margin, y: y + 4 }, thickness: 0.4, color: rgb(0.65, 0.65, 0.65) });
    y -= 5;
  }
  pdf.getPages().forEach((p, index) => p.drawText((index + 1) + ' / ' + pdf.getPageCount(), { x: width - margin - 35, y: 24, size, font }));
  pdf.setTitle(title);
  return pdf.save();
}
