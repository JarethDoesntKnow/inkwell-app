import { PDFDocument } from '@cantoo/pdf-lib';
import fontkit from '@cantoo/fontkit';
import { productionGlyphs, productionPdfFonts, wrapProductionGlyphs } from '../../production/pdfText.js';
import type { MoodView, MoodViewCard } from './output.js';

export async function moodPdf(view: MoodView, loadFont: (file: string) => Uint8Array | Promise<Uint8Array>,
  imageFor: (card: MoodViewCard) => Promise<Uint8Array | null>, generatedAt = new Date()) {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const font = await pdf.embedFont(await loadFont(productionPdfFonts.regular), { subset: false });
  const date = generatedAt.toISOString().slice(0, 10);
  const title = view.name || 'Mood board';
  const placeholders = view.cards.map(card => card.kind !== 'image' ? ''
    : card.availability === 'unattached' ? 'Image upload pending or unattached'
    : 'Image unavailable' + (card.assetId ? ' (' + card.assetId.slice(0, 8) + ')' : ''));
  const contents = view.cards.map(card => [card.title, card.caption, card.attribution].filter(Boolean));
  const text = await productionGlyphs(pdf, font, [title, 'Generated ' + date, ...view.targets, ...placeholders, ...contents.flat()], loadFont);
  const size: [number, number] = [612, 792];
  let page = pdf.addPage(size), y = 752;
  function need(height: number) {
    if (y - height >= 48) return;
    page = pdf.addPage(size);
    y = 752;
  }
  function write(value: string, pointSize: number) {
    for (const line of wrapProductionGlyphs(text.glyphs(value), 532, pointSize)) {
      need(pointSize + 4);
      let x = 40;
      for (const run of line) {
        page.drawText(run.text, { x, y, font: run.font, size: pointSize });
        x += run.font.widthOfTextAtSize(run.text, pointSize);
      }
      y -= pointSize + 4;
    }
  }
  write(title, 22);
  write('Generated ' + date, 10);
  for (const target of view.targets) write(target, 11);
  for (const [index, card] of view.cards.entries()) {
    y -= 12;
    need(card.kind === 'image' ? 220 : 25);
    if (card.kind === 'image') {
      const data = card.availability === 'available' ? await imageFor(card) : null;
      const image = data ? await pdf.embedJpg(data).catch(() => null) : null;
      if (image) {
        const { width, height } = image.scaleToFit(532, 185);
        page.drawImage(image, { x: 40, y: y - height, width, height });
        y -= height + 16;
      } else write(placeholders[index] || 'Image unavailable', 11);
    }
    for (const value of contents[index]) write(value, card.kind === 'section' ? 15 : 11);
  }
  return pdf.save();
}
