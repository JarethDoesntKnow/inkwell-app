import { PDFDocument } from '@cantoo/pdf-lib';
import fontkit from '@cantoo/fontkit';
import { productionGlyphs, productionPdfFonts, wrapProductionGlyphs } from '../../production/pdfText.js';
import { callSheetLines, type PublicCallSheet } from './output.js';

export async function callSheetPdf(view: PublicCallSheet, loadFont: (file: string) => Uint8Array | Promise<Uint8Array>,
  roster?: string[], notes?: string[]) {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const font = await pdf.embedFont(await loadFont(productionPdfFonts.regular), { subset: false });
  const title = [view.title, view.revision === null ? 'DRAFT' : `Release ${view.revision}`,
    roster ? 'Full production · member only' : view.recipient?.name ?? 'General', view.timezone].join(' · ');
  const lines = [...callSheetLines(view), ...(notes ?? [])];
  const headings = ['Schedule and call details', 'Recipient roster'];
  const glyphs = await productionGlyphs(pdf, font, [title, ...lines, ...headings, ...(roster ?? [])], loadFont);
  const wrapped = (value: string, size: number) => wrapProductionGlyphs(glyphs.glyphs(value), 532, size);
  let page = pdf.addPage([612, 792]), y = 752;
  function draw(line: ReturnType<typeof wrapped>[number], size: number) {
    let x = 40;
    for (const run of line) {
      page.drawText(run.text, { x, y, size, font: run.font });
      x += run.font.widthOfTextAtSize(run.text, size);
    }
    y -= size + 4;
  }
  function heading(label: string) {
    for (const line of wrapped(title, 12).slice(0, 8)) draw(line, 12);
    for (const line of wrapped(label, 10)) draw(line, 10);
  }
  const sections = roster ? [lines, roster] : [lines];
  heading(headings[0]);
  if (glyphs.missing) {
    page.drawText('Unsupported characters are shown as [U+...] code points.', { x: 40, y, size: 9, font });
    y -= 14;
  }
  for (const [index, section] of sections.entries()) {
    const label = headings[index];
    if (index) {
      if (y < 90) { page = pdf.addPage([612, 792]); y = 752; heading(label); }
      else for (const line of wrapped(label, 10)) draw(line, 10);
    }
    for (const value of section) for (const line of wrapped(value, 10)) {
      if (y < 55) { page = pdf.addPage([612, 792]); y = 752; heading(label); }
      draw(line, 10);
    }
  }
  const pages = pdf.getPages();
  for (const [index, item] of pages.entries()) item.drawText(`Page ${index + 1} of ${pages.length}`, { x: 40, y: 26, size: 9, font });
  return pdf.save();
}
