import { HTTPException } from 'hono/http-exception';
import type { ScriptDoc } from '@inkwell/shared/kernel';
import { cleanImportedScript, importFile, isPdfBytes, isZipBytes } from '@inkwell/shared/modules/transfer';
import { packageExtension, readProductionPackage } from './productionPackage.js';
import { extractPdfItems, pdfItemsToDoc } from '#modules/pdf';

/** The uploaded file of a multipart form, or a clear 400 when there is none. */
export async function uploadedFile(c: { req: { formData(): Promise<FormData> } }): Promise<{ form: FormData; file: File }> {
  const form = await c.req.formData().catch(() => {
    throw new HTTPException(400, { message: 'Send the file as a multipart form upload.' });
  });
  const file = form.get('file');
  if (!(file instanceof File)) throw new HTTPException(400, { message: 'Choose a file to import.' });
  if (!file.size) throw new HTTPException(400, { message: `${file.name || 'This file'} is empty, so there is nothing to import. Choose the file again, or save a fresh copy from the app it came from and import that.` });
  return { form, file };
}

export const formParent = (form: FormData) => {
  const v = form.get('parentId');
  return typeof v === 'string' && v ? v : null;
};

const IMPORT_HELP = 'Check that it is a complete file saved by Inkwell, Final Draft, Fountain, Celtx, Word, RTF, HTML, plain text or PDF, or save it again from the app it came from and import that copy.';

export async function parseUpload(name: string, data: Uint8Array): Promise<ScriptDoc> {
  const ext = name.split('.').pop()?.toLowerCase();
  if (isPdfBytes(data) || ext === 'pdf') {
    let extracted: Awaited<ReturnType<typeof extractPdfItems>>;
    try {
      extracted = await extractPdfItems(data);
    } catch {
      throw new HTTPException(422, { message: `${name} could not be read as a PDF. It may be damaged or password-protected. ${IMPORT_HELP}` });
    }
    if (!extracted.items.length) throw new HTTPException(422, { message: `${name} has no selectable text and may be scanned. Run text recognition (OCR), then import a text-based PDF, or export the script as Fountain or plain text.` });
    return cleanImportedScript(pdfItemsToDoc(extracted.items, extracted.pageHeight));
  }
  try {
    if (ext === 'docx' || ext === 'celtx') return importFile(name, data);
    if (isZipBytes(data) || ext === 'zip' || name.toLowerCase().endsWith(packageExtension)) {
      // Sniff ZIP archives by content and recognize Inkwell production packages by manifest,
      // regardless of filename (including browser-renamed "(1).zip"). Unknown or corrupt
      // ZIPs throw and return 422 rather than falling through to Fountain.
      return readProductionPackage(data);
    }
    return importFile(name, data);
  } catch (e) {
    if (e instanceof HTTPException) throw e;
    const reason = e instanceof SyntaxError ? 'the file is not valid JSON' : (e as Error).message;
    throw new HTTPException(422, { message: `Could not import ${name}: ${reason}. ${IMPORT_HELP}` });
  }
}
