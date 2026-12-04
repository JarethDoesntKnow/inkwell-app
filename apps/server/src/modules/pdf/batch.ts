import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { zipSync } from 'fflate';
import { ydocToScript } from '@inkwell/shared/kernel';
import type { Env } from '../../auth.js';
import { readDoc } from '../../collab.js';
import { safeFile } from '../../kernel/document/downloadName.js';
import { writeDocAccess } from '../../kernel/document/repository.js';
import { projectBody } from '../../core/http/projectBody.js';
import { commentsFor } from './comments.js';
import { loadFonts } from './fonts.js';
import { exportPdf } from '@inkwell/shared/modules/pdf';

export const pdfBatchRoutes = new Hono<Env>();

/** One watermarked PDF per recipient, zipped. */
pdfBatchRoutes.post('/docs/:id/export/pdf-batch', async (c) => {
  const b = await projectBody(c);
  const { doc } = writeDocAccess(c, c.req.param('id'));
  const recipients: string[] = (Array.isArray(b.recipients) ? b.recipients : []).map(String).filter(Boolean).slice(0, 200);
  if (!recipients.length) throw new HTTPException(400, { message: 'Add at least one recipient' });
  const script = ydocToScript(readDoc(`doc:${doc.id}`));
  const files: Record<string, Uint8Array> = {};
  for (const r of recipients) files[`${safeFile(doc.name)} - ${safeFile(r)}.pdf`] = await exportPdf(script, { fonts: loadFonts(), watermark: r, password: b.password || undefined, includeNotes: !!b.notes, comments: b.notes ? commentsFor(doc.id) : [] });
  writeDocAccess(c, doc.id);
  return new Response(zipSync(files) as unknown as BodyInit, { headers: { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="${encodeURIComponent(safeFile(doc.name))}-watermarked.zip"` } });
});
