import { classifyLayout, type LayoutLine } from '../formatting/index.js';
import { type Block, type Line, type ScriptDoc, type TextRun, emptyDoc, lineText, newId, allLines } from '../../model.js';
import { elementFormat, looksLikeSceneHeading, resolveFormat, langStrings } from '../formatting/index.js';
import { paginate, pageToText, type PaginateOptions } from '../pagination/index.js';
import { parseFountain } from './fountain.js';
import { xmlEscape } from '../../kernel/text/xml.js';
import { printedDoc } from '../../kernel/document/printed.js';

// ---------------------------------------------------------------------------
// Plain text: exact paginated layout, one page per block, page numbers top-right.

export function writeText(doc: ScriptDoc, opts: PaginateOptions = {}): string {
  const layout = paginate(doc, opts);
  const parts: string[] = [];
  const tp = titlePageText(doc);
  if (tp) parts.push(tp);
  layout.pages.forEach((p, i) => {
    const header = i === 0 && !layout.format.firstPageNumber ? '' : `${' '.repeat(Math.max(0, 75 - p.label.length - 1))}${p.label}.`;
    parts.push((header ? header + '\n\n' : '\n\n') + pageToText(p, layout));
  });
  return parts.join('\n\f\n') + '\n';
}

function center(s: string, width = 85): string {
  return ' '.repeat(Math.max(0, Math.floor((width - s.length) / 2))) + s;
}

export function titlePageText(doc: ScriptDoc): string {
  const tp = doc.meta.titlePage || {};
  if (!tp.title && !tp.authors) return '';
  const rows: string[] = Array(18).fill('');
  if (tp.title) for (const l of tp.title.split('\n')) rows.push(center(l.toUpperCase()));
  rows.push('');
  if (tp.credit) rows.push(center(tp.credit));
  rows.push('');
  if (tp.authors) for (const l of tp.authors.split('\n')) rows.push(center(l));
  if (tp.source) rows.push('', ...tp.source.split('\n').map((l) => center(l)));
  while (rows.length < 48) rows.push('');
  if (tp.draftDate) rows.push(' '.repeat(60) + tp.draftDate);
  if (tp.contact) for (const l of tp.contact.split('\n')) rows.push(' '.repeat(15) + l);
  if (tp.copyright) rows.push(' '.repeat(15) + tp.copyright);
  return rows.join('\n').replace(/\s+$/, '');
}

// ---------------------------------------------------------------------------
// HTML: semantic, styled with the same element geometry. Re-importable.

function runsHtml(runs: TextRun[], uppercase?: boolean): string {
  return runs
    .filter((r) => !r.del)
    .map((r) => {
      let t = xmlEscape(uppercase ? r.text.toUpperCase() : r.text).replace(/\n/g, '<br>');
      if (r.bold) t = `<b>${t}</b>`;
      if (r.italic) t = `<i>${t}</i>`;
      if (r.underline) t = `<u>${t}</u>`;
      if (r.rev) t = `<span class="rev" data-rev="${xmlEscape(r.rev)}">${t}</span>`;
      return t;
    })
    .join('');
}

export function writeHtml(input: ScriptDoc, opts: { includeNotes?: boolean } = {}): string {
  const doc = printedDoc(input);
  const f = resolveFormat(doc.meta);
  const layout = paginate(doc);
  const title = doc.meta.titlePage?.title || 'Untitled';
  const css: string[] = [];
  for (const [id, e] of Object.entries(f.elements)) {
    css.push(
      `.el-${id}{margin:${e.spaceBefore}em 0 0 ${(e.marginLeft - 1.5).toFixed(2)}in;width:${e.width.toFixed(2)}in;${e.uppercase ? 'text-transform:uppercase;' : ''}${e.align && e.align !== 'left' ? `text-align:${e.align};` : ''}${e.bold ? 'font-weight:bold;' : ''}${e.italic ? 'font-style:italic;' : ''}${e.underline ? 'text-decoration:underline;' : ''}${(e.lineSpacing || 1) > 1 ? `line-height:${e.lineSpacing};` : ''}}`,
    );
  }
  const lineHtml = (l: Line) => {
    const e = elementFormat(f, l.type);
    if (l.type === 'pagebreak') return '<hr class="el-pagebreak" data-type="pagebreak">';
    const np = e.print === false && !opts.includeNotes;
    const num = l.type === 'scene' ? layout.sceneNumbers.get(l.id) : undefined;
    const body = l.type === 'scene' && l.omitted ? langStrings(doc.meta.lang).omitted : runsHtml(l.runs);
    const attrs = [`class="el el-${l.type}${np ? ' np' : ''}"`, `data-type="${xmlEscape(l.type)}"`];
    if (num) attrs.push(`data-scene="${xmlEscape(num)}"`);
    if (l.level) attrs.push(`data-level="${l.level}"`);
    if (l.omitted) attrs.push('data-omitted="1"');
    const contd = layout.contd.has(l.id) ? ` (${langStrings(doc.meta.lang).contd})` : '';
    return `<p ${attrs.join(' ')}>${num ? `<span class="sn">${xmlEscape(num)}</span>` : ''}${e.prefix ? xmlEscape(e.prefix) : ''}${body}${e.suffix ? xmlEscape(e.suffix) : ''}${contd}</p>`;
  };
  const body: string[] = [];
  const tp = doc.meta.titlePage || {};
  if (tp.title || tp.authors) {
    body.push('<section class="title-page">');
    if (tp.title) body.push(`<h1 data-field="title">${xmlEscape(tp.title).replace(/\n/g, '<br>')}</h1>`);
    for (const k of ['credit', 'authors', 'source', 'draftDate', 'contact', 'copyright', 'notes'] as const) if (tp[k]) body.push(`<p data-field="${k}">${xmlEscape(tp[k]!).replace(/\n/g, '<br>')}</p>`);
    body.push('</section>');
  }
  body.push('<main class="script">');
  for (const b of doc.blocks) {
    if (b.kind === 'line') body.push(lineHtml(b));
    else {
      body.push(`<div class="columns columns-${b.variant}" data-variant="${b.variant}">`);
      for (const col of b.columns) body.push(`<div class="column">${col.map(lineHtml).join('')}</div>`);
      body.push('</div>');
    }
  }
  body.push('</main>');
  return `<!doctype html>
<html lang="${xmlEscape(doc.meta.lang || 'en')}">
<head>
<meta charset="utf-8">
<meta name="generator" content="Inkwell">
<meta name="inkwell-template" content="${xmlEscape(doc.meta.template)}">
<title>${xmlEscape(title)}</title>
<style>
body{background:#fff;color:#000;font:12pt/1 "Courier Prime","Courier New",Courier,monospace;margin:0}
.script,.title-page{width:6in;margin:1in auto;padding:0 1in 0 1.5in;box-sizing:content-box}
.el{white-space:pre-wrap;margin-right:0}
.el-pagebreak{border:0;border-top:1px dashed #999;margin:1em 0}
.sn{position:absolute;margin-left:-0.75in}
.title-page{text-align:center;min-height:9in;page-break-after:always}
.title-page h1{font-size:12pt;font-weight:normal;text-transform:uppercase;margin-top:3in}
.columns{display:flex;gap:0.2in;margin-top:1em}.columns .column{flex:1}.columns .el{width:auto!important;margin-left:0!important}
.columns-dual .el-character{margin-left:0.9in!important}
.rev::after{content:"";}
.np{color:#777;font-style:italic}
@media print{.np{display:none}}
${css.join('\n')}
@media print{.title-page{margin-top:0}}
</style>
</head>
<body>
${body.join('\n')}
</body>
</html>
`;
}

export function parseHtml(html: string, opts: { genId?: () => string } = {}): ScriptDoc {
  const gen = opts.genId || (() => newId());
  const doc = emptyDoc((html.match(/name="inkwell-template" content="([^"]+)"/) || [])[1] || 'feature');
  const lang = html.match(/<html[^>]*lang="([^"]+)"/);
  if (lang) doc.meta.lang = lang[1];
  const decode = (s: string) =>
    s
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&');
  const runsOf = (inner: string): TextRun[] => {
    const runs: TextRun[] = [];
    const re = /<(b|i|u)>|<\/(b|i|u)>|<span class="sn">[^<]*<\/span>|<[^>]+>|([^<]+)/g;
    const st = { b: 0, i: 0, u: 0 };
    let m: RegExpExecArray | null;
    while ((m = re.exec(inner))) {
      if (m[1]) st[m[1] as 'b']++;
      else if (m[2]) st[m[2] as 'b']--;
      else if (m[3]) {
        const r: TextRun = { text: decode(m[3]) };
        if (st.b) r.bold = true;
        if (st.i) r.italic = true;
        if (st.u) r.underline = true;
        runs.push(r);
      } else if (/^<br/i.test(m[0])) runs.push({ text: '\n' });
    }
    return runs;
  };
  const tp: Record<string, string> = {};
  for (const m of html.matchAll(/<(?:h1|p) data-field="(\w+)">([\s\S]*?)<\/(?:h1|p)>/g)) tp[m[1]] = decode(m[2]);
  doc.meta.titlePage = tp;
  const blocks: Block[] = [];
  const inkwell = /data-type="/.test(html);
  if (inkwell) {
    const main = html.slice(html.indexOf('<main'), html.lastIndexOf('</main>'));
    const tokenRe = /<div class="columns[^"]*" data-variant="(\w+)">|<div class="column">|<\/div>|<p ([^>]*)>([\s\S]*?)<\/p>|<hr[^>]*data-type="pagebreak"[^>]*>/g;
    let cols: Line[][] | null = null;
    let variant = 'dual';
    let m: RegExpExecArray | null;
    let depth = 0;
    while ((m = tokenRe.exec(main))) {
      if (m[1]) {
        cols = [];
        variant = m[1];
        depth = 0;
      } else if (m[0] === '<div class="column">') {
        cols?.push([]);
        depth++;
      } else if (m[0] === '</div>') {
        if (depth > 0) depth--;
        else if (cols) {
          blocks.push({ kind: 'columns', id: gen(), variant: variant as 'dual', columns: cols });
          cols = null;
        }
      } else if (m[0].startsWith('<hr')) blocks.push({ kind: 'line', id: gen(), type: 'pagebreak', runs: [] });
      else {
        const attrs = m[2];
        const type = (attrs.match(/data-type="([^"]+)"/) || [])[1] || 'action';
        const line: Line = { kind: 'line', id: gen(), type, runs: runsOf(m[3]) };
        const fmt = elementFormat(resolveFormat(doc.meta), type);
        // strip printed prefix/suffix and automatic CONT'D
        let t = lineText(line);
        if (fmt.prefix && t.startsWith(fmt.prefix)) line.runs = trimRuns(line.runs, fmt.prefix.length, 0);
        t = lineText(line);
        if (fmt.suffix && t.endsWith(fmt.suffix)) line.runs = trimRuns(line.runs, 0, fmt.suffix.length);
        if (type === 'character') {
          const lt = lineText(line);
          const mm = lt.match(/ \([^)]*\)$/);
          if (mm && /CONT|SUITE|FORTS/.test(mm[0])) line.runs = trimRuns(line.runs, 0, mm[0].length);
        }
        const sc = attrs.match(/data-scene="([^"]+)"/);
        if (sc && type === 'scene') line.sceneNumber = sc[1];
        const lv = attrs.match(/data-level="(\d+)"/);
        if (lv) line.level = +lv[1];
        if (/data-omitted/.test(attrs)) {
          line.omitted = true;
          line.runs = [];
        }
        if (cols) cols[cols.length - 1].push(line);
        else blocks.push(line);
      }
    }
    doc.blocks = blocks;
    if (blocks.some((b) => b.kind === 'line' && b.sceneNumber)) {
      // only treat numbers as locked if the source said so: HTML always prints numbers, so leave unlocked
      for (const b of allLines(blocks)) delete b.sceneNumber;
    }
    return doc;
  }
  // Foreign HTML: take paragraph text and parse it as Fountain
  const text = decode(html.replace(/<\/(p|div|h\d|li)>/gi, '\n\n').replace(/<head[\s\S]*?<\/head>/i, ''));
  const parsed = parseFountain(text, opts);
  parsed.meta.titlePage = { ...parsed.meta.titlePage, ...tp };
  return parsed;
}

function trimRuns(runs: TextRun[], head: number, tail: number): TextRun[] {
  const out = runs.map((r) => ({ ...r }));
  while (head > 0 && out.length) {
    const r = out[0];
    const n = Math.min(head, r.text.length);
    r.text = r.text.slice(n);
    head -= n;
    if (!r.text) out.shift();
  }
  while (tail > 0 && out.length) {
    const r = out[out.length - 1];
    const n = Math.min(tail, r.text.length);
    r.text = r.text.slice(0, r.text.length - n);
    tail -= n;
    if (!r.text) out.pop();
  }
  return out;
}

// ---------------------------------------------------------------------------
// JSON

export const JSON_FORMAT = 'inkwell-screenplay';

export function writeJson(doc: ScriptDoc): string {
  return JSON.stringify({ format: JSON_FORMAT, version: 1, document: doc }, null, 2) + '\n';
}

export function parseJson(src: string): ScriptDoc {
  const o = JSON.parse(src);
  const doc = o?.format === JSON_FORMAT ? o.document : o;
  if (!doc || !Array.isArray(doc.blocks) || !doc.meta) throw new Error('Not an Inkwell JSON document');
  return doc as ScriptDoc;
}

/** Plain text import: our own fixed-width export, or Fountain-like text. */
export function parsePlainText(src: string, opts: { genId?: () => string } = {}): ScriptDoc {
  const text = src.replace(/\r\n?/g, '\n');
  const rows = text.split('\n');
  const indented = rows.filter((r) => /^ {10,}\S/.test(r)).length;
  if (indented > rows.filter((r) => r.trim()).length * 0.4) {
    const lines: LayoutLine[] = [];
    let gap = 0;
    for (const r of rows) {
      if (r.includes('\f')) {
        lines.push({ x: 0, text: '', gapBefore: 0, pageBreak: true });
        continue;
      }
      if (!r.trim()) {
        gap++;
        continue;
      }
      let row = r.replace(/\s+\*$/, '');
      const m = row.match(/^(\s*)(\d+[A-Z]*)(\s{3,})(\S.*)$/);
      if (m) {
        // scene number in the left margin (and maybe the right margin too)
        row = ' '.repeat(m[1].length + m[2].length + m[3].length) + m[4].replace(new RegExp(`\\s{3,}${m[2]}$`), '');
      }
      const lead = row.length - row.trimStart().length;
      lines.push({ x: lead / 10, text: row.trim(), gapBefore: gap });
      gap = 0;
    }
    const doc = emptyDoc();
    doc.blocks = classifyLayout(lines, opts);
    if (doc.blocks.some((b) => b.kind === 'line' && b.sceneNumber)) doc.meta.sceneNumbers = { show: true, locked: true };
    return doc;
  }
  return parseFountain(text, opts);
}
