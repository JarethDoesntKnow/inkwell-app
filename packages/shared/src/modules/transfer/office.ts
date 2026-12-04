import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { DOMParser } from '@xmldom/xmldom';
import { type Block, type Line, type ScriptDoc, type TextRun, emptyDoc, newId, normalizeRuns } from '../../model.js';
import { type Format, elementFormat, resolveFormat, langStrings, classifyLayout, type LayoutLine } from '../formatting/index.js';
import { computeContd, sceneNumbersFor } from '../pagination/index.js';
import { xmlEscape } from '../../kernel/text/xml.js';
import { printedDoc } from '../../kernel/document/printed.js';

const TW = 1440; // twips per inch

const TP_FIELDS: [keyof import('../../model.js').TitlePage, string][] = [
  ['title', 'Title Page Title'],
  ['credit', 'Title Page Credit'],
  ['authors', 'Title Page Authors'],
  ['source', 'Title Page Source'],
  ['notes', 'Title Page Notes'],
  ['draftDate', 'Title Page Draft Date'],
  ['contact', 'Title Page Contact'],
  ['copyright', 'Title Page Copyright'],
];
const TP_ALIGN: Record<string, string> = { title: 'center', credit: 'center', authors: 'center', source: 'center', notes: 'center', draftDate: 'right', contact: 'left', copyright: 'left' };

/** Classify layout lines, rebuilding column blocks (dual dialogue, A/V, multi) from group markers. */
function classifyWithGroups(lines: LayoutLine[], opts: { genId: () => string; customTypes?: import('../formatting/index.js').ElementFormat[] }): Block[] {
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const g = lines[i].group;
    if (!g) {
      const chunk: LayoutLine[] = [];
      while (i < lines.length && !lines[i].group) chunk.push(lines[i++]);
      out.push(...classifyLayout(chunk, opts));
      continue;
    }
    const [variant, gid, , count] = g.split(':');
    const cols: LayoutLine[][] = Array.from({ length: Math.max(2, Number(count) || 2) }, () => []);
    while (i < lines.length && lines[i].group && lines[i].group!.split(':')[1] === gid) {
      const ci = Number(lines[i].group!.split(':')[2]) || 0;
      (cols[ci] ||= []).push({ ...lines[i], group: undefined, gapBefore: 1 });
      i++;
    }
    out.push({ kind: 'columns', id: opts.genId(), variant: (['dual', 'av', 'multi'].includes(variant) ? variant : 'multi') as 'dual', columns: cols.map((c) => classifyLayout(c, opts) as Line[]) });
  }
  return out;
}

function printableLines(doc: ScriptDoc, f: Format): { line: Line; col?: { variant: string; index: number; count: number; block: string } }[] {
  void f;
  const out: { line: Line; col?: { variant: string; index: number; count: number; block: string } }[] = [];
  for (const b of doc.blocks) {
    if (b.kind === 'line') {
      out.push({ line: b });
    } else
      b.columns.forEach((col, i) => {
        for (const l of col) out.push({ line: l, col: { variant: b.variant, index: i, count: b.columns.length, block: b.id } });
      });
  }
  return out;
}

function displayRuns(l: Line, f: Format, doc: ScriptDoc, contd: Set<string>): TextRun[] {
  const e = elementFormat(f, l.type);
  const lang = langStrings(doc.meta.lang);
  let runs: TextRun[] = l.type === 'scene' && l.omitted ? [{ text: lang.omitted }] : l.runs.filter((r) => !r.del);
  if (e.uppercase) runs = runs.map((r) => ({ ...r, text: r.text.toUpperCase() }));
  if (e.prefix) runs = [{ text: e.prefix }, ...runs];
  if (e.suffix) runs = [...runs, { text: e.suffix }];
  if (l.type === 'character' && contd.has(l.id)) runs = [...runs, { text: ` (${lang.contd})` }];
  return runs;
}

// ---------------------------------------------------------------------------
// RTF

function rtfEscape(s: string): string {
  let o = '';
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (ch === '\\' || ch === '{' || ch === '}') o += '\\' + ch;
    else if (ch === '\n') o += '\\line ';
    else if (ch === '\t') o += '\\tab ';
    else if (c > 127) {
      if (c > 0xffff) {
        const hi = Math.floor((c - 0x10000) / 0x400) + 0xd800;
        const lo = ((c - 0x10000) % 0x400) + 0xdc00;
        o += `\\u${hi - 65536}?\\u${lo - 65536}?`;
      } else o += `\\u${c > 32767 ? c - 65536 : c}?`;
    } else o += ch;
  }
  return o;
}

export function writeRtf(input: ScriptDoc): string {
  const doc = printedDoc(input);
  const f = resolveFormat(doc.meta);
  const contd = computeContd(doc.blocks);
  const nums = sceneNumbersFor(doc.blocks, !!doc.meta.sceneNumbers?.locked);
  const styles = f.order.filter((t) => t !== 'pagebreak');
  const styleIdx = new Map(styles.map((t, i) => [t, i + 1]));
  const out: string[] = [];
  out.push('{\\rtf1\\ansi\\ansicpg1252\\deff0\\uc1');
  out.push('{\\fonttbl{\\f0\\fmodern\\fcharset0 Courier Prime;}{\\f1\\fmodern\\fcharset0 Courier New;}}');
  const tpBase = styles.length + 1;
  out.push('{\\stylesheet' + styles.map((t) => `{\\s${styleIdx.get(t)} ${rtfEscape(elementFormat(f, t).label)};}`).join('') + TP_FIELDS.map(([, n], k) => `{\\s${tpBase + k} ${n};}`).join('') + '}');
  out.push('{\\info{\\title ' + rtfEscape(doc.meta.titlePage?.title || 'Untitled') + '}{\\doccomm Inkwell}}');
  out.push(`\\paperw${Math.round(f.page.pageWidth * TW)}\\paperh${Math.round(f.page.pageHeight * TW)}\\margl${1.5 * TW}\\margr${TW}\\margt${Math.round(f.page.marginTop * TW)}\\margb${Math.round(f.page.marginBottom * TW)}\\titlepg`);
  out.push('{\\header\\pard\\qr\\f0\\fs24 {\\field{\\*\\fldinst PAGE}}.\\par}');
  out.push('\\f0\\fs24');
  const tp = doc.meta.titlePage || {};
  if (tp.title || tp.authors) {
    const before: Record<string, number> = { title: 36 * 240, credit: 480, authors: 240, source: 480, notes: 480, draftDate: 2880, contact: 240, copyright: 120 };
    TP_FIELDS.forEach(([k], idx) => {
      const v = tp[k];
      if (typeof v !== 'string' || !v) return;
      const al = TP_ALIGN[k] === 'center' ? '\\qc' : TP_ALIGN[k] === 'right' ? '\\qr' : '\\ql';
      out.push(`\\pard\\s${tpBase + idx}${al}\\sb${before[k]} ${k === 'title' ? `{\\caps ${rtfEscape(v)}}` : rtfEscape(v)}\\par`);
    });
    out.push('\\page');
  }
  let first = true;
  for (const { line: l, col } of printableLines(doc, f)) {
    if (l.type === 'pagebreak') {
      out.push('\\page');
      continue;
    }
    const e = elementFormat(f, l.type);
    let left = l.ml ?? e.marginLeft;
    let width = e.width;
    if (col) {
      // RTF has no simple columns: indent column 2 cells
      left = col.index === 0 ? 1.5 : 4.5;
      width = 3.0;
    }
    const right = f.page.pageWidth - 1 - (left + width);
    const sb = first ? 0 : e.spaceBefore * 240;
    first = false;
    const align = e.align === 'center' ? '\\qc' : e.align === 'right' ? '\\qr' : '\\ql';
    const props = `\\pard\\s${styleIdx.get(l.type) || 0}${align}\\li${Math.round((left - 1.5) * TW)}\\ri${Math.max(0, Math.round(right * TW))}\\sb${sb}${(e.lineSpacing || 1) > 1 ? `\\sl${240 * (e.lineSpacing || 1)}\\slmult1` : ''}${e.pageBreakBefore ? '\\pagebb' : ''}`;
    const num = l.type === 'scene' && doc.meta.sceneNumbers?.show !== false && f.sceneNumberSide !== 'none' ? nums.get(l.id) : undefined;
    const body = displayRuns(l, f, doc, contd)
      .map((r) => {
        const fmt = `${r.bold || e.bold ? '\\b' : ''}${r.italic || e.italic ? '\\i' : ''}${r.underline || e.underline ? '\\ul' : ''}`;
        return fmt ? `{${fmt} ${rtfEscape(r.text)}}` : rtfEscape(r.text);
      })
      .join('');
    const hidden = e.print === false ? '\\v' : '';
    out.push(`${props}${col ? `{\\*\\inkcol ${col.variant}:${col.block}:${col.index}:${col.count}}` : ''} {${hidden} ${num ? `${rtfEscape(num)}\\tab ` : ''}${body}}\\par`);
  }
  out.push('}');
  return out.join('\n') + '\n';
}

/** Minimal RTF reader: paragraphs with indents, alignment, styles and b/i/u. */
export function parseRtf(input: string, opts: { genId?: () => string } = {}): ScriptDoc {
  // column-group markers written by Inkwell: {\*\inkcol variant:block:index:count}
  const groups: string[] = [];
  const src = input.replace(/\{\\\*\\inkcol ([^}]*)\}/g, (_m, g: string) => {
    groups.push(g.trim());
    return `\\inkcol${groups.length - 1} `;
  });
  const styleNames = new Map<number, string>();
  const ss = src.match(/\{\\stylesheet([\s\S]*?)\}\s*\}/);
  if (ss) for (const m of (ss[1] + '}').matchAll(/\{\\s(\d+)[^ ]* ([^;}]+);\}/g)) styleNames.set(+m[1], m[2].trim());
  let margl = 1.5 * TW;
  const ml = src.match(/\\margl(\d+)/);
  if (ml) margl = +ml[1];
  type St = { b: boolean; i: boolean; ul: boolean; skip: boolean };
  const stack: St[] = [];
  let st: St = { b: false, i: false, ul: false, skip: false };
  let para = { li: 0, align: 'left' as 'left' | 'center' | 'right', style: 0, sb: 0, group: undefined as string | undefined };
  let runs: TextRun[] = [];
  const lines: LayoutLine[] = [];
  let pendingBreak = false;
  let uc = 1;
  let skipChars = 0;
  const emit = () => {
    const text = runs.map((r) => r.text).join('');
    const nr = normalizeRuns(runs);
    lines.push({
      x: (margl + para.li) / TW,
      text,
      gapBefore: para.sb >= 120 ? 1 : 0,
      align: para.align,
      style: styleNames.get(para.style),
      bold: nr.length === 1 && !!nr[0].bold,
      italic: nr.length === 1 && !!nr[0].italic,
      underline: nr.length === 1 && !!nr[0].underline,
      pageBreak: pendingBreak,
      group: para.group,
    });
    pendingBreak = false;
    runs = [];
  };
  const addText = (t: string) => {
    if (st.skip || !t) return;
    if (skipChars > 0) {
      const n = Math.min(skipChars, t.length);
      skipChars -= n;
      t = t.slice(n);
      if (!t) return;
    }
    runs.push({ text: t, ...(st.b ? { bold: true } : {}), ...(st.i ? { italic: true } : {}), ...(st.ul ? { underline: true } : {}) });
  };
  const DEST = new Set(['fonttbl', 'colortbl', 'stylesheet', 'info', 'header', 'footer', 'headerl', 'headerr', 'footerl', 'footerr', 'pict', 'object', 'fldinst', 'listtable', 'listoverridetable', 'rsidtbl', 'generator', 'xmlnstbl', 'themedata', 'colorschememapping', 'latentstyles', 'datastore']);
  let i = 0;
  let groupStart = false;
  while (i < src.length) {
    const c = src[i];
    if (c === '{') {
      stack.push(st);
      st = { ...st };
      groupStart = true;
      i++;
      continue;
    }
    if (c === '}') {
      st = stack.pop() || st;
      i++;
      groupStart = false;
      continue;
    }
    if (c === '\\') {
      const n = src[i + 1];
      if (n === '\\' || n === '{' || n === '}') {
        addText(n);
        i += 2;
        groupStart = false;
        continue;
      }
      if (n === "'") {
        const hex = src.substr(i + 2, 2);
        addText(cp1252(parseInt(hex, 16)));
        i += 4;
        continue;
      }
      if (n === '*') {
        st.skip = true;
        i += 2;
        continue;
      }
      const m = /^\\([a-z]+)(-?\d+)? ?/.exec(src.slice(i, i + 40));
      if (!m) {
        i += 2;
        continue;
      }
      const word = m[1];
      const arg = m[2] != null ? +m[2] : undefined;
      i += m[0].length;
      if (groupStart && DEST.has(word)) st.skip = true;
      groupStart = false;
      if (st.skip) continue;
      switch (word) {
        case 'par':
          emit();
          break;
        case 'pard':
          para = { li: 0, align: 'left', style: 0, sb: 0, group: undefined };
          break;
        case 'inkcol':
          para.group = groups[arg || 0];
          break;
        case 'li':
          para.li = arg || 0;
          break;
        case 'qc':
          para.align = 'center';
          break;
        case 'qr':
          para.align = 'right';
          break;
        case 'ql':
          para.align = 'left';
          break;
        case 's':
          para.style = arg || 0;
          break;
        case 'sb':
          para.sb = arg || 0;
          break;
        case 'page':
          pendingBreak = true;
          break;
        case 'b':
          st.b = arg !== 0;
          break;
        case 'i':
          st.i = arg !== 0;
          break;
        case 'ul':
          st.ul = arg !== 0;
          break;
        case 'ulnone':
          st.ul = false;
          break;
        case 'plain':
          st.b = st.i = st.ul = false;
          break;
        case 'line':
          addText('\n');
          break;
        case 'tab':
          addText(runs.length ? ' ' : '');
          break;
        case 'uc':
          uc = arg ?? 1;
          break;
        case 'u': {
          let code = arg || 0;
          if (code < 0) code += 65536;
          addText(String.fromCharCode(code));
          skipChars = uc;
          break;
        }
      }
      continue;
    }
    if (c === '\r' || c === '\n') {
      i++;
      continue;
    }
    // plain text run
    let j = i;
    while (j < src.length && !'\\{}\r\n'.includes(src[j])) j++;
    addText(src.slice(i, j));
    groupStart = false;
    i = j;
  }
  if (runs.length) emit();
  // drop leading scene numbers we wrote ("12\tINT. ..." became "12 INT...")
  const fixed = lines.map((l) => (l.style === 'Scene Heading' ? { ...l, text: l.text.replace(/^\d+[A-Z]*\s+(?=\S)/, '') } : l));
  const doc = emptyDoc();
  let body = fixed;
  const tpField = (style?: string) => TP_FIELDS.find(([, n]) => n === style)?.[0];
  if (fixed.some((l) => tpField(l.style))) {
    // Inkwell-written title page: fields are named by paragraph style
    const tp: Record<string, string> = {};
    for (const l of fixed) {
      const k = tpField(l.style);
      if (k && l.text.trim()) tp[k] = tp[k] ? `${tp[k]}\n${l.text}` : l.text;
    }
    doc.meta.titlePage = tp;
    body = fixed.filter((l) => !tpField(l.style));
    if (body[0]) body[0] = { ...body[0], pageBreak: false };
  } else {
    // title page = everything before the first page break if centred
    const firstBreak = fixed.findIndex((l) => l.pageBreak);
    if (firstBreak > 0 && fixed.slice(0, firstBreak).every((l) => l.align !== 'left' || !l.style)) {
      const tpLines = fixed.slice(0, firstBreak).filter((l) => l.text.trim());
      const centered = tpLines.filter((l) => l.align === 'center');
      const tp: Record<string, string | undefined> = { title: centered[0]?.text };
      let k = 1;
      if (centered[k] && /^(written|screenplay|teleplay|story)?\s*by\b|^by$/i.test(centered[k].text)) tp.credit = centered[k++].text;
      if (centered[k] && !/based on/i.test(centered[k].text)) tp.authors = centered[k++].text;
      if (centered[k]) tp.source = centered[k].text;
      tp.draftDate = tpLines.find((l) => l.align === 'right')?.text;
      tp.contact = tpLines.filter((l) => l.align === 'left').map((l) => l.text).join('\n') || undefined;
      for (const key of Object.keys(tp)) if (!tp[key]) delete tp[key];
      doc.meta.titlePage = tp as Record<string, string>;
      body = fixed.slice(firstBreak);
      body[0] = { ...body[0], pageBreak: false };
    }
  }
  const customTypes: import('../formatting/index.js').ElementFormat[] = [];
  doc.blocks = withPageBreaks(body, { ...opts, customTypes });
  if (customTypes.length) doc.meta.customTypes = customTypes;
  return doc;
}

function withPageBreaks(lines: LayoutLine[], opts: { genId?: () => string; customTypes?: import('../formatting/index.js').ElementFormat[] }): Block[] {
  const gen = opts.genId || (() => newId());
  const out: Block[] = [];
  let chunk: LayoutLine[] = [];
  const flush = () => {
    if (chunk.length) out.push(...classifyWithGroups(chunk, { genId: gen, customTypes: opts.customTypes }));
    chunk = [];
  };
  for (const l of lines) {
    if (l.pageBreak && out.length + chunk.length > 0) {
      flush();
      out.push({ kind: 'line', id: gen(), type: 'pagebreak', runs: [] });
    }
    chunk.push({ ...l, pageBreak: false });
  }
  flush();
  return out;
}

const CP1252: Record<number, string> = { 0x80: '€', 0x82: '‚', 0x84: '„', 0x85: '…', 0x91: '‘', 0x92: '’', 0x93: '“', 0x94: '”', 0x96: '–', 0x97: '—', 0x99: '™' };
function cp1252(c: number): string {
  return CP1252[c] || String.fromCharCode(c);
}

// ---------------------------------------------------------------------------
// DOCX

const FIXED_DATE = new Date('2000-01-01T00:00:00Z');

function styleId(label: string): string {
  return label.replace(/[^A-Za-z0-9]/g, '');
}

export function writeDocx(input: ScriptDoc): Uint8Array {
  const doc = printedDoc(input);
  const f = resolveFormat(doc.meta);
  const contd = computeContd(doc.blocks);
  const nums = sceneNumbersFor(doc.blocks, !!doc.meta.sceneNumbers?.locked);
  const leftMargin = 1.5;
  const rightMargin = 1.0;
  const styles: string[] = [];
  styles.push(
    `<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Courier Prime" w:hAnsi="Courier Prime" w:cs="Courier New"/><w:sz w:val="24"/><w:szCs w:val="24"/><w:lang w:val="${xmlEscape(doc.meta.lang || 'en')}"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="exact"/></w:pPr></w:pPrDefault></w:docDefaults>`,
  );
  styles.push('<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>');
  for (const t of f.order) {
    const e = elementFormat(f, t);
    if (t === 'pagebreak') continue;
    const right = f.page.pageWidth - rightMargin - (e.marginLeft + e.width);
    const jc = e.align === 'center' ? 'center' : e.align === 'right' ? 'right' : 'left';
    styles.push(
      `<w:style w:type="paragraph" w:customStyle="1" w:styleId="${styleId(e.label)}"><w:name w:val="${xmlEscape(e.label)}"/><w:basedOn w:val="Normal"/><w:pPr>${e.pageBreakBefore ? '<w:pageBreakBefore/>' : ''}${['scene', 'character', 'parenthetical', 'shot'].includes(t) ? '<w:keepNext/>' : ''}<w:spacing w:before="${e.spaceBefore * 240}" w:after="0" w:line="${240 * (e.lineSpacing || 1)}" w:lineRule="exact"/><w:ind w:left="${Math.round((e.marginLeft - leftMargin) * TW)}" w:right="${Math.max(0, Math.round(right * TW))}"/><w:jc w:val="${jc}"/></w:pPr><w:rPr>${e.uppercase ? '<w:caps/>' : ''}${e.bold ? '<w:b/>' : ''}${e.italic ? '<w:i/>' : ''}${e.underline ? '<w:u w:val="single"/>' : ''}${e.print === false ? '<w:vanish/>' : ''}</w:rPr></w:style>`,
    );
  }
  for (const [k, n] of TP_FIELDS) styles.push(`<w:style w:type="paragraph" w:customStyle="1" w:styleId="${styleId(n)}"><w:name w:val="${n}"/><w:basedOn w:val="Normal"/><w:pPr><w:jc w:val="${TP_ALIGN[k]}"/></w:pPr>${k === 'title' ? '<w:rPr><w:caps/></w:rPr>' : ''}</w:style>`);
  const run = (r: TextRun) => {
    const props = `${r.bold ? '<w:b/>' : ''}${r.italic ? '<w:i/>' : ''}${r.underline ? '<w:u w:val="single"/>' : ''}`;
    const parts = r.text.split('\n');
    return parts
      .map((p, i) => `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}${i > 0 ? '<w:br/>' : ''}<w:t xml:space="preserve">${xmlEscape(p)}</w:t></w:r>`)
      .join('');
  };
  const body: string[] = [];
  const tp = doc.meta.titlePage || {};
  const tpPara = (field: string, text: string, before: number) => `<w:p><w:pPr><w:pStyle w:val="${styleId(TP_FIELDS.find(([k]) => k === field)![1])}"/><w:spacing w:before="${before}"/><w:jc w:val="${TP_ALIGN[field]}"/></w:pPr>${run({ text })}</w:p>`;
  if (tp.title || tp.authors) {
    const before: Record<string, number> = { title: 36 * 240, credit: 480, authors: 240, source: 480, notes: 480, draftDate: 2880, contact: 240, copyright: 120 };
    for (const [k] of TP_FIELDS) {
      const v = tp[k];
      if (typeof v === 'string' && v) body.push(tpPara(k, v, before[k]));
    }
    body.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
  }
  const para = (l: Line, inCell: boolean) => {
    const e = elementFormat(f, l.type);
    const ind = inCell ? '<w:ind w:left="0" w:right="0"/>' : l.ml != null || l.mr != null ? `<w:ind w:left="${Math.round(((l.ml ?? e.marginLeft) - leftMargin) * TW)}" w:right="${Math.round(((l.mr ?? f.page.pageWidth - e.marginLeft - e.width) - rightMargin) * TW)}"/>` : '';
    const num = l.type === 'scene' && doc.meta.sceneNumbers?.show !== false && f.sceneNumberSide !== 'none' ? nums.get(l.id) : undefined;
    const runs = displayRuns(l, f, doc, contd);
    return `<w:p><w:pPr><w:pStyle w:val="${styleId(e.label)}"/>${ind}</w:pPr>${num ? `<w:r><w:t xml:space="preserve">${xmlEscape(num)}  </w:t></w:r>` : ''}${runs.map(run).join('')}</w:p>`;
  };
  for (const b of doc.blocks) {
    if (b.kind === 'line') {
      if (b.type === 'pagebreak') body.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
      else body.push(para(b, false));
      continue;
    }
    // column blocks (dual dialogue, A/V, multi-column) become a one-row table
    const n = b.columns.length;
    const w = Math.floor((f.page.pageWidth - leftMargin - rightMargin) * TW / n);
    body.push(
      `<w:tbl><w:tblPr><w:tblW w:w="${w * n}" w:type="dxa"/><w:tblCaption w:val="inkwell:${b.variant}"/><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${b.columns.map(() => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid><w:tr>${b.columns
        .map((col) => `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/></w:tcPr>${col.length ? col.map((l) => para(l, true)).join('') : '<w:p/>'}</w:tc>`)
        .join('')}</w:tr></w:tbl><w:p/>`,
    );
  }
  void printableLines;
  body.push(
    `<w:sectPr><w:headerReference w:type="default" r:id="rIdHeader"/><w:titlePg/><w:pgSz w:w="${Math.round(f.page.pageWidth * TW)}" w:h="${Math.round(f.page.pageHeight * TW)}"/><w:pgMar w:top="${Math.round(f.page.marginTop * TW)}" w:right="${rightMargin * TW}" w:bottom="${Math.round(f.page.marginBottom * TW)}" w:left="${leftMargin * TW}" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>`,
  );
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>',
    ),
    '_rels/.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>',
    ),
    'docProps/core.xml': strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${xmlEscape(tp.title || 'Untitled')}</dc:title><dc:creator>${xmlEscape(tp.authors || '')}</dc:creator><dc:description>inkwell:${xmlEscape(doc.meta.template)}</dc:description></cp:coreProperties>`,
    ),
    'word/_rels/document.xml.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rIdHeader" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/></Relationships>',
    ),
    'word/styles.xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles ${W}>${styles.join('')}</w:styles>`),
    'word/header1.xml': strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:hdr ${W}><w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>2</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r><w:r><w:t>.</w:t></w:r></w:p></w:hdr>`,
    ),
    'word/document.xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>${body.join('')}</w:body></w:document>`),
  };
  const zipInput: Record<string, [Uint8Array, { mtime: Date }]> = {};
  for (const [k, v] of Object.entries(files)) zipInput[k] = [v, { mtime: FIXED_DATE }];
  return zipSync(zipInput, { level: 6 });
}

type El = import('@xmldom/xmldom').Element;
function byTag(el: El | import('@xmldom/xmldom').Document, tag: string): El[] {
  return Array.from(el.getElementsByTagName(tag) as unknown as ArrayLike<El>);
}

export function parseDocx(data: Uint8Array, opts: { genId?: () => string } = {}): ScriptDoc {
  const files = unzipSync(data);
  const docXml = files['word/document.xml'];
  if (!docXml) throw new Error('Not a .docx file (word/document.xml missing)');
  const parser = new DOMParser();
  const styleNames = new Map<string, string>();
  const styleInd = new Map<string, number>();
  const styleJc = new Map<string, string>();
  if (files['word/styles.xml']) {
    const sd = parser.parseFromString(strFromU8(files['word/styles.xml']), 'text/xml');
    for (const s of byTag(sd, 'w:style')) {
      const id = s.getAttribute('w:styleId') || '';
      const name = byTag(s, 'w:name')[0]?.getAttribute('w:val') || id;
      styleNames.set(id, name);
      const ind = byTag(s, 'w:ind')[0];
      if (ind) styleInd.set(id, +(ind.getAttribute('w:left') || ind.getAttribute('w:start') || 0));
      const jc = byTag(s, 'w:jc')[0];
      if (jc) styleJc.set(id, jc.getAttribute('w:val') || 'left');
    }
  }
  const dd = parser.parseFromString(strFromU8(docXml), 'text/xml');
  const sect = byTag(dd, 'w:pgMar')[0];
  const marginLeft = +(sect?.getAttribute('w:left') || 1440) / TW;
  const lines: LayoutLine[] = [];
  let pendingBreak = false;
  const readPara = (p: El, group?: string) => {
    const ppr = byTag(p, 'w:pPr')[0];
    const sid = ppr ? byTag(ppr, 'w:pStyle')[0]?.getAttribute('w:val') || '' : '';
    const ind = ppr ? byTag(ppr, 'w:ind')[0] : undefined;
    const left = ind ? +(ind.getAttribute('w:left') || ind.getAttribute('w:start') || 0) : styleInd.get(sid) || 0;
    const jcEl = ppr ? byTag(ppr, 'w:jc')[0] : undefined;
    const jc = jcEl?.getAttribute('w:val') || styleJc.get(sid) || 'left';
    const runs: TextRun[] = [];
    for (const r of byTag(p, 'w:r')) {
      const rpr = byTag(r, 'w:rPr')[0];
      const base: Partial<TextRun> = {};
      if (rpr && byTag(rpr, 'w:b').length) base.bold = true;
      if (rpr && byTag(rpr, 'w:i').length) base.italic = true;
      if (rpr && byTag(rpr, 'w:u').length) base.underline = true;
      for (let n = r.firstChild; n; n = n.nextSibling) {
        const name = (n as El).nodeName;
        if (name === 'w:t') runs.push({ text: n.textContent || '', ...base });
        else if (name === 'w:tab') runs.push({ text: ' ', ...base });
        else if (name === 'w:br') {
          if ((n as El).getAttribute('w:type') === 'page') pendingBreak = true;
          else runs.push({ text: '\n', ...base });
        }
      }
    }
    const text = runs.map((r) => r.text).join('');
    if (!text.trim()) return;
    const style = styleNames.get(sid);
    const nr = normalizeRuns(runs);
    lines.push({
      x: marginLeft + left / TW,
      text: style === 'Scene Heading' ? text.replace(/^\d+[A-Z]*\s{2}/, '') : text,
      gapBefore: 1,
      align: jc === 'center' ? 'center' : jc === 'right' || jc === 'end' ? 'right' : 'left',
      style,
      bold: nr.every((r) => r.bold),
      italic: nr.every((r) => r.italic),
      underline: nr.every((r) => r.underline),
      pageBreak: pendingBreak,
      group,
    });
    pendingBreak = false;
  };
  const bodyEl = byTag(dd, 'w:body')[0];
  let tbl = 0;
  for (let n = bodyEl?.firstChild; n; n = n.nextSibling) {
    const el = n as El;
    if (el.nodeName === 'w:p') readPara(el);
    else if (el.nodeName === 'w:tbl') {
      tbl++;
      const cap = byTag(el, 'w:tblCaption')[0]?.getAttribute('w:val') || '';
      const variant = cap.startsWith('inkwell:') ? cap.slice(8) : 'multi';
      for (const tr of byTag(el, 'w:tr')) {
        const cells = byTag(tr, 'w:tc');
        cells.forEach((tc, ci) => {
          for (const p of byTag(tc, 'w:p')) readPara(p, `${variant}:t${tbl}:${ci}:${cells.length}`);
        });
      }
    }
  }
  const doc = emptyDoc();
  const core = files['docProps/core.xml'] ? strFromU8(files['docProps/core.xml']) : '';
  const tm = core.match(/inkwell:(\w+)/);
  if (tm) doc.meta.template = tm[1];
  // title page: Inkwell names title-page fields by style; otherwise unstyled paragraphs before the first styled one
  const tpField = (style?: string) => TP_FIELDS.find(([, n]) => n === style)?.[0];
  let firstStyled = -1;
  if (lines.some((l) => tpField(l.style))) {
    const tp: Record<string, string> = {};
    for (const l of lines) {
      const k = tpField(l.style);
      if (k) tp[k] = tp[k] ? `${tp[k]}\n${l.text}` : l.text;
    }
    doc.meta.titlePage = tp;
    firstStyled = lines.findIndex((l) => !tpField(l.style));
  } else {
    firstStyled = lines.findIndex((l) => l.style && styleNames.size && l.style !== 'Normal');
    if (firstStyled > 0) {
      const tpl = lines.slice(0, firstStyled);
      const c = tpl.filter((l) => l.align === 'center');
      const tp: Record<string, string> = {};
      let k = 0;
      if (c[k]) tp.title = c[k++].text;
      if (c[k] && /^(written|screenplay|teleplay|story)?\s*by\b|^by$/i.test(c[k].text)) tp.credit = c[k++].text;
      if (c[k] && !/based on/i.test(c[k].text)) tp.authors = c[k++].text;
      if (c[k]) tp.source = c[k].text;
      const r = tpl.find((l) => l.align === 'right');
      if (r) tp.draftDate = r.text;
      const lc = tpl.filter((l) => l.align === 'left').map((l) => l.text);
      if (lc.length) tp.contact = lc.join('\n');
      doc.meta.titlePage = tp;
    }
  }
  const body = firstStyled > 0 ? lines.slice(firstStyled).map((l, i) => (i === 0 ? { ...l, pageBreak: false } : l)) : lines;
  const gen = opts.genId || (() => newId());
  const blocks: Block[] = [];
  const customTypes: import('../formatting/index.js').ElementFormat[] = [];
  let chunk: LayoutLine[] = [];
  for (const l of body) {
    if (l.pageBreak && (blocks.length || chunk.length)) {
      blocks.push(...classifyWithGroups(chunk, { genId: gen, customTypes }));
      chunk = [];
      blocks.push({ kind: 'line', id: gen(), type: 'pagebreak', runs: [] });
    }
    // Normal-styled body text is classified by indentation
    chunk.push({ ...l, style: l.style === 'Normal' ? undefined : l.style, pageBreak: false });
  }
  blocks.push(...classifyWithGroups(chunk, { genId: gen, customTypes }));
  if (customTypes.length) doc.meta.customTypes = customTypes;
  doc.blocks = blocks;
  return doc;
}

// ---------------------------------------------------------------------------
// Celtx (classic .celtx project archive with an HTML script)

const CELTX_CLASSES: Record<string, string> = {
  sceneheading: 'scene',
  action: 'action',
  character: 'character',
  dialog: 'dialogue',
  dialogue: 'dialogue',
  parenthetical: 'parenthetical',
  transition: 'transition',
  shot: 'shot',
  act: 'section',
  text: 'action',
};

export function parseCeltx(data: Uint8Array, opts: { genId?: () => string } = {}): ScriptDoc {
  let html = '';
  try {
    const files = unzipSync(data);
    const name = Object.keys(files).find((k) => /script.*\.html?$/i.test(k)) || Object.keys(files).find((k) => /\.html?$/i.test(k));
    if (!name) throw new Error('No script found in Celtx archive');
    html = strFromU8(files[name]);
  } catch (e) {
    // maybe the user uploaded the inner HTML directly
    html = strFromU8(data);
    if (!/<p[^>]+class=/i.test(html)) throw e;
  }
  return parseCeltxHtml(html, opts);
}

export function parseCeltxHtml(html: string, opts: { genId?: () => string } = {}): ScriptDoc {
  const gen = opts.genId || (() => newId());
  const doc = emptyDoc();
  const t = html.match(/<title>([^<]*)<\/title>/i);
  if (t && t[1].trim()) doc.meta.titlePage = { title: t[1].trim() };
  const blocks: Line[] = [];
  for (const m of html.matchAll(/<p[^>]*class="([^"]+)"[^>]*>([\s\S]*?)<\/p>/gi)) {
    const cls = m[1].toLowerCase().split(/\s+/).find((c) => CELTX_CLASSES[c]);
    if (!cls) continue;
    const inner = m[2];
    const runs: TextRun[] = [];
    const st = { b: 0, i: 0, u: 0 };
    for (const tok of inner.matchAll(/<(\/?)(b|strong|i|em|u)\b[^>]*>|<br\s*\/?>|<[^>]+>|([^<]+)/gi)) {
      if (tok[2]) {
        const k = tok[2].toLowerCase();
        const key = k === 'strong' ? 'b' : k === 'em' ? 'i' : (k as 'b');
        st[key] += tok[1] ? -1 : 1;
      } else if (/^<br/i.test(tok[0])) runs.push({ text: '\n' });
      else if (tok[3]) {
        const text = tok[3].replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
        runs.push({ text, ...(st.b > 0 ? { bold: true } : {}), ...(st.i > 0 ? { italic: true } : {}), ...(st.u > 0 ? { underline: true } : {}) });
      }
    }
    const nr = normalizeRuns(runs);
    if (nr.length) {
      nr[0].text = nr[0].text.replace(/^\s+/, '');
      nr[nr.length - 1].text = nr[nr.length - 1].text.replace(/\s+$/, '');
    }
    const line: Line = { kind: 'line', id: gen(), type: CELTX_CLASSES[cls], runs: normalizeRuns(nr) };
    if (line.type === 'section') line.level = 1;
    blocks.push(line);
  }
  doc.blocks = blocks;
  return doc;
}
