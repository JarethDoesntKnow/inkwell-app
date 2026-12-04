import type { PdfTextItem } from '@inkwell/shared/modules/pdf';

/** Extract positioned text items from a PDF with pdf.js (legacy Node build). */
export async function extractPdfItems(data: Uint8Array): Promise<{ items: PdfTextItem[]; pageHeight: number; pages: number }> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: new Uint8Array(data), useSystemFonts: false, disableFontFace: true, verbosity: 0, fontExtraProperties: true });
  const pdf = await task.promise;
  const items: PdfTextItem[] = [];
  let pageHeight = 792;
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const vp = page.getViewport({ scale: 1 });
    pageHeight = vp.height;
    const tc = await page.getTextContent();
    // text content only carries generic family names; the operator list loads
    // the real fonts so bold/italic faces can be recognised by name
    const realName = new Map<string, string>();
    try {
      await page.getOperatorList();
      for (const fn of new Set((tc.items as { fontName?: string }[]).map((i) => i.fontName).filter(Boolean) as string[])) {
        try {
          const f = page.commonObjs.get(fn) as { name?: string } | undefined;
          if (f?.name) realName.set(fn, f.name);
        } catch {
          /* font not loaded */
        }
      }
    } catch {
      /* fall back to generic names */
    }
    for (const it of tc.items as { str: string; transform: number[]; width: number; fontName: string }[]) {
      if (!('str' in it)) continue;
      const style = (tc.styles as Record<string, { fontFamily?: string }>)[it.fontName];
      const name = `${it.fontName} ${realName.get(it.fontName) || ''} ${style?.fontFamily || ''}`;
      items.push({ page: p, x: it.transform[4], y: it.transform[5], str: it.str, width: it.width, bold: /bold/i.test(name), italic: /italic|oblique/i.test(name) });
    }
  }
  await task.destroy();
  return { items, pageHeight, pages: pdf.numPages };
}
