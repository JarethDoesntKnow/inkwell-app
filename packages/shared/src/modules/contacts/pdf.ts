import { PDFDocument } from '@cantoo/pdf-lib';
import fontkit from '@cantoo/fontkit';
import { productionGlyphs, productionPdfFonts, wrapProductionGlyphs } from '../../production/pdfText.js';
import { directoryRows, type ContactExport } from './output.js';
import type { Contacts } from './projection.js';

export async function contactsPdf(directory: Contacts, loadFont: (file: string) => Uint8Array | Promise<Uint8Array>,
  options: ContactExport = {}) {
  const { rows } = directoryRows(directory, options);
  const contents = ['Production directory', ...rows.map(row => row.filter(Boolean).join(' | '))];
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const font = await pdf.embedFont(await loadFont(productionPdfFonts.regular), { subset: false });
  const text = await productionGlyphs(pdf, font, contents, loadFont);
  const pageSize: [number, number] = [612, 792];
  let page = pdf.addPage(pageSize), y = 752;
  for (const row of contents) for (const line of wrapProductionGlyphs(text.glyphs(row), 532, 12)) {
    if (y < 58) {
      page = pdf.addPage(pageSize);
      y = 752;
    }
    let x = 40;
    for (const run of line) {
      page.drawText(run.text, { x, y, size: 12, font: run.font });
      x += run.font.widthOfTextAtSize(run.text, 12);
    }
    y -= 17;
  }
  for (const page of pdf.getPages()) page.drawText('Internal contact directory', { x: 40, y: 30, size: 9, font });
  return pdf.save();
}
