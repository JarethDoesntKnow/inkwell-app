import { PDFDocument } from '@cantoo/pdf-lib';
import fontkit from '@cantoo/fontkit';
import { productionGlyphs, productionPdfFonts, wrapProductionGlyphs } from '../../production/pdfText.js';
import { scheduleDayFacts, scheduleDate, schedulePages, scheduleStripName } from './output.js';
import type { ScheduleBoard } from './projection.js';

export async function schedulePdf(board: ScheduleBoard, loadFont: (file: string) => Uint8Array | Promise<Uint8Array>,
  options: { inactive?: boolean; notes?: boolean; generatedAt?: Date } = {}) {
  const contents: { value: string; size: number; gap?: number }[] = [];
  contents.push({ value: board.name, size: 18 }, { value: 'Generated ' + (options.generatedAt ?? new Date()).toISOString(), size: 9 });
  for (const day of board.days.filter(day => day.live)) {
    contents.push({ value: [day.label, scheduleDate(day), day.unit, day.timezone].filter(Boolean).join(' · '), size: 13, gap: 14 });
    const facts = scheduleDayFacts(day);
    for (const value of [facts.summary, facts.call, ...facts.warnings].filter(Boolean)) contents.push({ value, size: 10 });
    if (options.notes && day.notes) contents.push({ value: day.notes, size: 9 });
    for (const row of day.strips) {
      if (row.status !== 'active') continue;
      const details = row.kind === 'scene' ? [row.scene?.script, schedulePages(row.eighths), row.scene?.cast.map(c => c.name).join(', ')] : [];
      contents.push({ value: [scheduleStripName(row), ...details, row.minutes === null ? null : `${row.minutes} min`, ...row.changes].filter(Boolean).join(' | '), size: 10 });
      if (options.notes && row.notes) contents.push({ value: row.notes, size: 9 });
    }
  }
  if (options.inactive) {
    contents.push({ value: 'Inactive and recovery appendix', size: 13, gap: 14 });
    for (const row of board.strips) {
      if (row.status === 'active' || row.status === 'unscheduled') continue;
      contents.push({ value: [scheduleStripName(row), row.status, ...row.changes].join(' | '), size: 10 });
      if (options.notes && row.notes) contents.push({ value: row.notes, size: 9 });
    }
  }
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const font = await pdf.embedFont(await loadFont(productionPdfFonts.regular), { subset: false });
  const text = await productionGlyphs(pdf, font, contents.map(row => row.value), loadFont);
  const width = 612, height = 792, margin = 40;
  const prepared = contents.map(row => ({ ...row, lines: wrapProductionGlyphs(text.glyphs(row.value), width - margin * 2, row.size) }));
  let page = pdf.addPage([width, height]), y = height - margin;
  if (text.missing) {
    page.drawText('Unsupported characters are shown as [U+...] code points.', { x: margin, y, size: 9, font });
    y -= 14;
  }
  for (const row of prepared) {
    y -= row.gap ?? 0;
    for (const line of row.lines) {
      if (y < margin) {
        page = pdf.addPage([width, height]);
        y = height - margin;
      }
      let x = margin;
      for (const run of line) {
        page.drawText(run.text, { x, y, size: row.size, font: run.font });
        x += run.font.widthOfTextAtSize(run.text, row.size);
      }
      y -= row.size + 4;
    }
  }
  return pdf.save();
}
