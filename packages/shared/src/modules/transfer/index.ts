import { writeCsv } from '../pagination/index.js';
import { portableCodecs } from '../../extensions/sharedModules.js';
import { CARRIED_ASSETS_ALIAS, CARRIED_ENVELOPE_ALIAS, type CarriedAlias } from '../../kernel/document/carried.js';
import type { ScriptDoc } from '../../model.js';
import { parseFountain, writeFountain } from './fountain.js';
import { parseFdx as parseFinalDraft, writeFdx as writeFinalDraft } from './fdx.js';
import { cleanImportedScript as clean } from './clean.js';
import { parseHtml, parseJson, parsePlainText, writeHtml, writeJson, writeText } from './simple.js';
import { parseCeltx, parseDocx, parseRtf, writeDocx, writeRtf } from './office.js';
import { strFromU8 } from 'fflate';

export type ExportFormat = 'fountain' | 'fdx' | 'pdf' | 'docx' | 'rtf' | 'html' | 'txt' | 'json' | 'csv';

export const EXPORT_FORMATS: { id: ExportFormat; label: string; ext: string; mime: string }[] = [
  { id: 'pdf', label: 'PDF', ext: 'pdf', mime: 'application/pdf' },
  { id: 'fdx', label: 'Final Draft (.fdx)', ext: 'fdx', mime: 'application/xml' },
  { id: 'fountain', label: 'Fountain', ext: 'fountain', mime: 'text/plain' },
  { id: 'docx', label: 'Word (.docx)', ext: 'docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  { id: 'rtf', label: 'Rich Text (.rtf)', ext: 'rtf', mime: 'application/rtf' },
  { id: 'html', label: 'HTML', ext: 'html', mime: 'text/html' },
  { id: 'txt', label: 'Plain text', ext: 'txt', mime: 'text/plain' },
  { id: 'json', label: 'Inkwell JSON', ext: 'json', mime: 'application/json' },
  { id: 'csv', label: 'Scene list (CSV)', ext: 'csv', mime: 'text/csv' },
];

export const IMPORT_EXTENSIONS = ['fountain', 'spmd', 'txt', 'fdx', 'json', 'html', 'htm', 'docx', 'rtf', 'celtx', 'pdf'];

const startsWithBytes = (data: Uint8Array, prefix: readonly number[]) =>
  data.length >= prefix.length && prefix.every((b, i) => data[i] === b);

/** Sniff ZIP archive magic bytes (local header, empty archive EOCD, or spanned archive). */
export function isZipBytes(data: Uint8Array): boolean {
  return data.length >= 4 && data[0] === 0x50 && data[1] === 0x4b && (
    (data[2] === 0x03 && data[3] === 0x04) ||
    (data[2] === 0x05 && data[3] === 0x06) ||
    (data[2] === 0x07 && data[3] === 0x08)
  );
}

/** Sniff PDF magic header (%PDF-). */
export function isPdfBytes(data: Uint8Array): boolean {
  return startsWithBytes(data, [0x25, 0x50, 0x44, 0x46, 0x2d]);
}

const BINARY_PREFIXES: readonly (readonly number[])[] = [
  [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], // PNG
  [0xff, 0xd8, 0xff], // JPEG
  [0x47, 0x49, 0x46, 0x38, 0x37, 0x61], // GIF87a
  [0x47, 0x49, 0x46, 0x38, 0x39, 0x61], // GIF89a
  [0x1f, 0x8b], // GZIP
  [0x42, 0x5a, 0x68], // BZIP2
  [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c], // 7z
  [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07], // RAR
  [0x7f, 0x45, 0x4c, 0x46], // ELF
  [0x00, 0x61, 0x73, 0x6d], // WASM
  [0x53, 0x51, 0x4c, 0x69, 0x74, 0x65, 0x20, 0x66, 0x6f, 0x72, 0x6d, 0x61, 0x74, 0x20, 0x33, 0x00], // SQLite
];

const utf8Fatal = new TextDecoder('utf-8', { fatal: true });

/** True when bytes look like binary data rather than UTF-8 script text. */
export function isBinaryBytes(data: Uint8Array): boolean {
  if (isZipBytes(data) || isPdfBytes(data)) return true;
  if (BINARY_PREFIXES.some(prefix => startsWithBytes(data, prefix))) return true;
  // RIFF....WEBP
  if (data.length >= 12 && startsWithBytes(data, [0x52, 0x49, 0x46, 0x46]) &&
      data[8] === 0x57 && data[9] === 0x45 && data[10] === 0x42 && data[11] === 0x50) return true;
  const sampleLen = Math.min(data.length, 8192);
  let controls = 0;
  for (let i = 0; i < sampleLen; i++) {
    const b = data[i];
    if (b === 0x00) return true;
    if (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0c && b !== 0x0d) controls++;
  }
  if (sampleLen > 0 && controls > Math.max(4, sampleLen * 0.05)) return true;
  try {
    utf8Fatal.decode(data);
  } catch {
    return true;
  }
  return false;
}

/** Export to every format except PDF (which needs fonts; see export/pdf.ts). */
export function exportText(doc: ScriptDoc, format: Exclude<ExportFormat, 'pdf' | 'docx'>, carried: readonly CarriedAlias[] = portableCodecs()): string {
  switch (format) {
    case 'fountain':
      return writeFountain(doc);
    case 'fdx':
      return writeFdx(doc, carried);
    case 'rtf':
      return writeRtf(doc);
    case 'html':
      return writeHtml(doc);
    case 'txt':
      return writeText(doc);
    case 'json':
      return writeJson(doc);
    case 'csv':
      return writeCsv(doc);
  }
}

export function exportBinary(doc: ScriptDoc, format: 'docx'): Uint8Array {
  void format;
  return writeDocx(doc);
}

/**
 * Import any supported file (except PDF, which needs pdf.js text extraction:
 * see pdfImport.ts). Throws a readable error for unsupported input.
 */
/** Read an uploaded script in any supported format, cleaned for storage (see clean.ts). */
export function importFile(name: string, data: Uint8Array, opts: { genId?: () => string } = {}, carried: readonly CarriedAlias[] = portableCodecs()): ScriptDoc {
  const doc = parseAnyFormat(name, data, opts, carried);
  const keys = [CARRIED_ENVELOPE_ALIAS, CARRIED_ASSETS_ALIAS, ...carried].map(alias => alias.metaKey);
  const clean = cleanImportedScript(doc, opts, carried);
  for (const key of keys) if (doc.meta[key] !== undefined) clean.meta[key] = doc.meta[key];
  return clean;
}

function parseAnyFormat(name: string, data: Uint8Array, opts: { genId?: () => string } = {}, carried: readonly CarriedAlias[] = portableCodecs()): ScriptDoc {
  const ext = (name.split('.').pop() || '').toLowerCase();
  if (ext === 'docx') return parseDocx(data, opts);
  if (ext === 'celtx') return parseCeltx(data, opts);
  if (ext === 'zip' || isZipBytes(data)) throw new Error('this ZIP archive is not a supported script format');
  if (isPdfBytes(data)) throw new Error('PDF files must be imported with the PDF importer');
  if (isBinaryBytes(data)) throw new Error('binary files cannot be imported as script text');
  const text = () => strFromU8(data).replace(/^\ufeff/, '');
  switch (ext) {
    case 'fountain':
    case 'spmd':
      return parseFountain(text(), opts);
    case 'txt':
      return parsePlainText(text(), opts);
    case 'fdx':
      return parseFdx(text(), opts, carried);
    case 'json':
      return parseJson(text());
    case 'html':
    case 'htm':
      return parseHtml(text(), opts);
    case 'rtf':
      return parseRtf(text(), opts);
    default: {
      const t = text();
      if (t.trimStart().startsWith('<?xml') && t.includes('<FinalDraft')) return parseFdx(t, opts, carried);
      if (t.trimStart().startsWith('{\\rtf')) return parseRtf(t, opts);
      if (t.trimStart().startsWith('{')) return parseJson(t);
      return parseFountain(t, opts);
    }
  }
}

export { SAFE_ID } from './clean.js';
export function cleanImportedScript(input: unknown, opts?: { genId?: () => string }, carried: readonly CarriedAlias[] = portableCodecs()): ScriptDoc {
  return clean(input, opts, carried);
}
export { csvCell } from '../../kernel/text/csv.js';
export function parseFdx(xml: string, opts?: { genId?: () => string }, carried: readonly CarriedAlias[] = portableCodecs()): ScriptDoc {
  return parseFinalDraft(xml, opts, carried);
}
export function writeFdx(doc: ScriptDoc, carried: readonly CarriedAlias[] = portableCodecs()): string {
  return writeFinalDraft(doc, carried);
}
export { parseEmphasis, runsToFountain, parseFountain, writeFountain, type ParseOptions } from './fountain.js';
export { writeText, titlePageText, writeHtml, parseHtml, JSON_FORMAT, writeJson, parseJson, parsePlainText } from './simple.js';
export { writeRtf, parseRtf, writeDocx, parseDocx, parseCeltx, parseCeltxHtml } from './office.js';
