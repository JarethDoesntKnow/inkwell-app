import { type Block, type Line, type ScriptDoc, type TextRun, type TitlePage, emptyDoc, lineText, newId, normalizeRuns } from '../../model.js';
import { looksLikeSceneHeading, withFormatCase } from '../formatting/index.js';
import { printedDoc } from '../../kernel/document/printed.js';

// ---------------------------------------------------------------------------
// Emphasis

/** Parse Fountain emphasis (***, **, *, _) and backslash escapes into runs. */
export function parseEmphasis(src: string): TextRun[] {
  const runs: TextRun[] = [];
  let bold = false;
  let italic = false;
  let underline = false;
  let buf = '';
  const flush = () => {
    if (buf) runs.push({ text: buf, ...(bold ? { bold } : {}), ...(italic ? { italic } : {}), ...(underline ? { underline } : {}) });
    buf = '';
  };
  const hasCloser = (from: number, marker: string) => {
    for (let j = from; j < src.length; j++) {
      if (src[j] === '\\') {
        j++;
        continue;
      }
      if (src.startsWith(marker, j) && (marker !== '*' || src[j + 1] !== '*' || src.startsWith('***', j))) return true;
    }
    return false;
  };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '\\' && i + 1 < src.length && '*_\\'.includes(src[i + 1])) {
      buf += src[i + 1];
      i++;
      continue;
    }
    if (c === '*') {
      const len = src.startsWith('***', i) ? 3 : src.startsWith('**', i) ? 2 : 1;
      const marker = '*'.repeat(len);
      const closing = len === 3 ? bold && italic : len === 2 ? bold : italic;
      if (closing || hasCloser(i + len, marker)) {
        flush();
        if (len === 3) {
          bold = !bold;
          italic = !italic;
        } else if (len === 2) bold = !bold;
        else italic = !italic;
        i += len - 1;
        continue;
      }
    }
    if (c === '_') {
      if (underline || hasCloser(i + 1, '_')) {
        flush();
        underline = !underline;
        continue;
      }
    }
    buf += c;
  }
  flush();
  return normalizeRuns(runs);
}

function escapeText(t: string): string {
  return t.replace(/\\/g, '\\\\').replace(/\*/g, '\\*').replace(/_/g, '\\_');
}

export function runsToFountain(runs: TextRun[]): string {
  let out = '';
  for (const r of runs) {
    if (r.del) continue;
    let t = escapeText(r.text);
    if (!t) continue;
    // keep surrounding whitespace outside the markers so they stay valid
    const m = t.match(/^(\s*)(.*?)(\s*)$/s)!;
    let core = m[2];
    if (core) {
      if (r.underline) core = `_${core}_`;
      if (r.bold && r.italic) core = `***${core}***`;
      else if (r.bold) core = `**${core}**`;
      else if (r.italic) core = `*${core}*`;
    }
    t = m[1] + core + m[3];
    out += t;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Parse

const TITLE_KEYS: Record<string, keyof TitlePage> = {
  title: 'title',
  credit: 'credit',
  author: 'authors',
  authors: 'authors',
  source: 'source',
  'draft date': 'draftDate',
  date: 'draftDate',
  contact: 'contact',
  copyright: 'copyright',
  notes: 'notes',
};

export interface ParseOptions {
  genId?: () => string;
}

function isUpperCue(t: string): boolean {
  const name = t.replace(/\s*\([^)]*\)\s*/g, '').replace(/\^$/, '').trim();
  return /[A-Z]/.test(name) && name === name.toUpperCase() && !/^[\d\s.,!?'"-]+$/.test(name);
}

export function parseFountain(src: string, opts: ParseOptions = {}): ScriptDoc {
  const gen = opts.genId || (() => newId());
  const doc = emptyDoc('feature');
  let text = src.replace(/\r\n?/g, '\n').replace(/^\uFEFF/, '');
  // boneyard
  text = text.replace(/\/\*[\s\S]*?\*\//g, '');
  let lines = text.split('\n');

  // Title page: only if the first line is "Key: value"
  const tp: TitlePage = {};
  if (/^[A-Za-z][A-Za-z ]*:/.test(lines[0] || '')) {
    let key = '';
    let i = 0;
    const extra: Record<string, string> = {};
    for (; i < lines.length; i++) {
      const l = lines[i];
      if (l.trim() === '') break;
      const m = l.match(/^([A-Za-z][A-Za-z ]*):\s*(.*)$/);
      if (m && !/^\s/.test(l)) {
        key = m[1].trim();
        const k = TITLE_KEYS[key.toLowerCase()];
        const v = m[2].trim();
        if (k) (tp as Record<string, string>)[k] = v ? ((tp as Record<string, string>)[k] ? (tp as Record<string, string>)[k] + '\n' + v : v) : (tp as Record<string, string>)[k] || '';
        else extra[key] = v;
      } else if (key) {
        const k = TITLE_KEYS[key.toLowerCase()];
        const v = l.trim();
        if (k) (tp as Record<string, string>)[k] = (tp as Record<string, string>)[k] ? `${(tp as Record<string, string>)[k]}\n${v}` : v;
        else extra[key] = extra[key] ? `${extra[key]}\n${v}` : v;
      }
    }
    if (Object.keys(extra).length) tp.extra = extra;
    lines = lines.slice(i + 1);
  }
  doc.meta.titlePage = tp;

  const blocks: Block[] = [];
  const push = (type: string, t: string, extra: Partial<Line> = {}) => {
    const runs = type === 'scene' || type === 'transition' || type === 'section' ? (t ? [{ text: t }] : []) : parseEmphasis(t);
    const line: Line = { kind: 'line', id: gen(), type, runs, ...extra };
    blocks.push(line);
    return line;
  };
  let anyNumber = false;

  const n = lines.length;
  for (let i = 0; i < n; i++) {
    const raw = lines[i];
    const t = raw.trim();
    const prevBlank = i === 0 || lines[i - 1].trim() === '';
    const nextBlank = i + 1 >= n || lines[i + 1].trim() === '';
    if (t === '') continue;

    // notes spanning a whole paragraph
    if (t.startsWith('[[') && prevBlank) {
      let j = i;
      let body = raw.trim();
      while (!body.endsWith(']]') && j + 1 < n && lines[j + 1].trim() !== '') {
        j++;
        body += '\n' + lines[j].trim();
      }
      if (body.endsWith(']]') && body.indexOf(']]') === body.length - 2) {
        push('note', body.slice(2, -2).trim());
        i = j;
        continue;
      }
    }
    if (/^={3,}$/.test(t)) {
      push('pagebreak', '');
      continue;
    }
    if (t.startsWith('#')) {
      const m = t.match(/^(#+)\s*(.*)$/)!;
      push('section', m[2], { level: m[1].length });
      continue;
    }
    if (t.startsWith('=') && !t.startsWith('==')) {
      push('synopsis', t.slice(1).trim());
      continue;
    }
    if (t.startsWith('~')) {
      push('lyrics', t.slice(1).trim());
      continue;
    }
    if (t.startsWith('>') && t.endsWith('<')) {
      push('centered', t.slice(1, -1).trim());
      continue;
    }
    if (t.startsWith('!')) {
      // forced action (may span lines until blank)
      let body = raw.replace(/^\s*!/, '');
      while (i + 1 < n && lines[i + 1].trim() !== '') body += '\n' + lines[++i];
      push('action', body);
      continue;
    }
    if (prevBlank && (/^\.[^.]/.test(t) || (looksLikeSceneHeading(t) && nextBlank) || (looksLikeSceneHeading(t) && /^(INT|EXT)/i.test(t)))) {
      let h = t.startsWith('.') ? t.slice(1).trim() : t;
      let sceneNumber: string | undefined;
      const sm = h.match(/\s*#([\w.-]+)#\s*$/);
      if (sm) {
        sceneNumber = sm[1];
        h = h.slice(0, sm.index).trim();
        anyNumber = true;
      }
      const omitted = /^OMITTED$/i.test(h);
      push('scene', omitted ? '' : h, { ...(sceneNumber ? { sceneNumber } : {}), ...(omitted ? { omitted: true } : {}) });
      continue;
    }
    if (prevBlank && nextBlank && (t.startsWith('>') || (/^[A-Z0-9 .'’-]+TO:$/.test(t) && t === t.toUpperCase()) || /^(FADE OUT|FADE TO BLACK|CUT TO BLACK)\.$/.test(t))) {
      push('transition', t.startsWith('>') ? t.slice(1).trim() : t);
      continue;
    }
    if (prevBlank && !nextBlank && (t.startsWith('@') || isUpperCue(t))) {
      let cue = t.startsWith('@') ? t.slice(1).trim() : t;
      const dual = /\^\s*$/.test(cue);
      if (dual) cue = cue.replace(/\s*\^\s*$/, '');
      const speech: Line[] = [];
      speech.push({ kind: 'line', id: gen(), type: 'character', runs: cue ? [{ text: cue }] : [] });
      while (i + 1 < n && (lines[i + 1].trim() !== '' || lines[i + 1] === '  ')) {
        i++;
        const dl = lines[i];
        const dt = dl.trim();
        if (dt.startsWith('(') && dt.endsWith(')')) speech.push({ kind: 'line', id: gen(), type: 'parenthetical', runs: parseEmphasis(dt) });
        else if (dt.startsWith('~')) speech.push({ kind: 'line', id: gen(), type: 'lyrics', runs: parseEmphasis(dt.slice(1).trim()) });
        else {
          const last = speech[speech.length - 1];
          if (last.type === 'dialogue') {
            const extraRuns = parseEmphasis(dl === '  ' ? '' : dt);
            last.runs = normalizeRuns([...last.runs, { text: '\n' }, ...extraRuns]);
          } else speech.push({ kind: 'line', id: gen(), type: 'dialogue', runs: parseEmphasis(dt) });
        }
      }
      if (dual) {
        // merge with the previous speech into a dual-dialogue block
        let j = blocks.length - 1;
        while (j >= 0 && blocks[j].kind === 'line' && ['dialogue', 'parenthetical', 'lyrics'].includes((blocks[j] as Line).type)) j--;
        if (j >= 0 && blocks[j].kind === 'line' && (blocks[j] as Line).type === 'character') {
          const left = blocks.splice(j) as Line[];
          blocks.push({ kind: 'columns', id: gen(), variant: 'dual', columns: [left, speech] });
          continue;
        }
      }
      blocks.push(...speech);
      continue;
    }
    // action paragraph (keep consecutive lines together, preserving line breaks)
    let body = raw.replace(/^\t/, '    ');
    while (i + 1 < n && lines[i + 1].trim() !== '' && !/^={3,}$/.test(lines[i + 1].trim())) body += '\n' + lines[++i];
    push('action', body.replace(/^\s+/, (s) => (s.length >= 2 ? s : '')));
  }
  doc.blocks = blocks;
  if (anyNumber) doc.meta.sceneNumbers = { show: true, locked: true };
  return doc;
}

// ---------------------------------------------------------------------------
// Write

const TP_ORDER: [keyof TitlePage, string][] = [
  ['title', 'Title'],
  ['credit', 'Credit'],
  ['authors', 'Author'],
  ['source', 'Source'],
  ['draftDate', 'Draft date'],
  ['contact', 'Contact'],
  ['copyright', 'Copyright'],
  ['notes', 'Notes'],
];

function tpValue(label: string, v: string): string {
  const parts = v.split('\n');
  if (parts.length === 1) return `${label}: ${v}`;
  return `${label}:\n` + parts.map((p) => `   ${p}`).join('\n');
}

export function writeFountain(input: ScriptDoc): string {
  // the script as printed: lines removed in a revision don't become empty elements
  const doc = withFormatCase(printedDoc(input));
  const out: string[] = [];
  const tp = doc.meta.titlePage || {};
  const tpl: string[] = [];
  for (const [k, label] of TP_ORDER) {
    const v = tp[k];
    if (typeof v === 'string' && v.trim()) tpl.push(tpValue(label, v));
  }
  for (const [k, v] of Object.entries(tp.extra || {})) tpl.push(tpValue(k, v));
  if (tpl.length) out.push(tpl.join('\n'), '');

  const locked = !!doc.meta.sceneNumbers?.locked;
  const para = (s: string) => out.push(s, '');

  const speechLines = (ls: Line[], dualMark: boolean) => {
    const o: string[] = [];
    ls.forEach((l, idx) => {
      const t = runsToFountain(l.runs);
      if (l.type === 'character') {
        let cue = t;
        if (!isUpperCue(cue) || cue !== cue.toUpperCase()) cue = '@' + cue;
        o.push(cue + (dualMark && idx === 0 ? ' ^' : ''));
      } else if (l.type === 'parenthetical') o.push(t.startsWith('(') ? t : `(${t})`);
      else if (l.type === 'lyrics') o.push('~' + t);
      else o.push(...t.split('\n').map((x) => (x === '' ? '  ' : x)));
    });
    return o;
  };

  const blocks = doc.blocks;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.kind === 'columns') {
      if (b.variant === 'dual') {
        const [a, c] = b.columns;
        out.push(...speechLines(a || [], false), '');
        out.push(...speechLines(c || [], true), '');
      } else {
        // A/V and multi-column: write columns sequentially with section markers
        b.columns.forEach((col) => {
          for (const l of col) para(lineToFountain(l, locked));
        });
      }
      continue;
    }
    if (b.type === 'character') {
      const speech: Line[] = [b];
      while (i + 1 < blocks.length && blocks[i + 1].kind === 'line' && ['parenthetical', 'dialogue', 'lyrics'].includes((blocks[i + 1] as Line).type)) speech.push(blocks[++i] as Line);
      out.push(...speechLines(speech, false), '');
      continue;
    }
    para(lineToFountain(b, locked));
  }
  while (out.length && out[out.length - 1] === '') out.pop();
  return out.join('\n') + '\n';
}

function lineToFountain(l: Line, locked: boolean): string {
  const t = runsToFountain(l.runs);
  const plain = lineText(l);
  switch (l.type) {
    case 'scene': {
      const num = l.sceneNumber && locked ? ` #${l.sceneNumber}#` : '';
      if (l.omitted) return `.OMITTED${num}`;
      const forced = looksLikeSceneHeading(plain) && !plain.startsWith('.') ? '' : '.';
      return `${forced}${plain}${num}`;
    }
    case 'transition':
      return (/TO:$/.test(plain) || /^(FADE OUT|FADE TO BLACK|CUT TO BLACK)\.$/.test(plain)) && plain === plain.toUpperCase() ? plain : `> ${plain}`;
    case 'centered':
      return `> ${t} <`;
    case 'section':
      return `${'#'.repeat(l.level || 1)} ${plain}`;
    case 'synopsis':
      return `= ${t}`;
    case 'note':
      return `[[${plain}]]`;
    case 'pagebreak':
      return '===';
    case 'lyrics':
      return `~${t}`;
    case 'parenthetical':
    case 'dialogue':
    case 'character':
      return t;
    default: {
      // action (and shots/custom types): force when it could be mistaken for something else
      const first = plain.split('\n')[0];
      const risky =
        looksLikeSceneHeading(first) ||
        (/[A-Z]/.test(first) && first === first.toUpperCase()) ||
        first.startsWith('#') ||
        first.startsWith('=') ||
        first.startsWith('~') ||
        first.startsWith('>') ||
        first.startsWith('!') ||
        first.startsWith('[[') ||
        first.startsWith('.') ||
        first.startsWith('@');
      return (risky && l.type === 'action') || (l.type !== 'action' && risky) ? `!${t}` : t;
    }
  }
}
