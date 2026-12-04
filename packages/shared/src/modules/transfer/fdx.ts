import { rememberLineMapping } from '../../kernel/document/lineMapping.js';
import { xmlEscape } from '../../kernel/text/xml.js';
import { CARRIED_ASSETS_ALIAS, CARRIED_ENVELOPE_ALIAS, type CarriedAlias } from '../../kernel/document/carried.js';
import { DOMParser } from '@xmldom/xmldom';
import { type Block, type ColumnsBlock, type Line, type RevisionDraft, type ScriptDoc, type TagDef, type TextRun, type TitlePage, emptyDoc, lineText, newId, normalizeRuns } from '../../model.js';
import { type ElementFormat, resolveFormat, withFormatCase } from '../formatting/index.js';

const TYPE_TO_FDX: Record<string, string> = {
  scene: 'Scene Heading',
  action: 'Action',
  character: 'Character',
  parenthetical: 'Parenthetical',
  dialogue: 'Dialogue',
  transition: 'Transition',
  shot: 'Shot',
  centered: 'Action',
  lyrics: 'Lyrics',
  note: 'Note',
  section: 'Outline',
  synopsis: 'Synopsis',
  pagebreak: 'Action',
  video: 'Video',
  audio: 'Audio',
  text: 'General',
};

const FDX_TO_TYPE: Record<string, string> = {
  'scene heading': 'scene',
  action: 'action',
  character: 'character',
  parenthetical: 'parenthetical',
  dialogue: 'dialogue',
  transition: 'transition',
  shot: 'shot',
  general: 'action',
  'cast list': 'action',
  lyrics: 'lyrics',
  note: 'note',
  outline: 'section',
  'outline 1': 'section',
  'outline 2': 'section',
  'outline 3': 'section',
  'new act': 'section',
  'end of act': 'section',
  synopsis: 'synopsis',
  video: 'video',
  audio: 'audio',
};

function textEl(r: TextRun, revIndex: Map<string, number>): string {
  const styles: string[] = [];
  if (r.bold) styles.push('Bold');
  if (r.italic) styles.push('Italic');
  if (r.underline) styles.push('Underline');
  if (r.del) styles.push('Strikeout');
  const attrs: string[] = [];
  if (r.rev && revIndex.has(r.rev)) attrs.push(`RevisionID="${revIndex.get(r.rev)}"`);
  if (styles.length) attrs.push(`Style="${styles.join('+')}"`);
  if (r.del) attrs.push('InkwellDeleted="Yes"');
  if (r.tags?.length) attrs.push(`InkwellTags="${xmlEscape(r.tags.join(','))}"`);
  return `<Text${attrs.length ? ' ' + attrs.join(' ') : ''}>${xmlEscape(r.text)}</Text>`;
}

function fdxColor(hex: string): string {
  // FDX uses 16-bit-per-channel colours: #RRRRGGGGBBBB
  const h = hex.replace('#', '');
  if (h.length !== 6) return hex;
  return '#' + [0, 2, 4].map((i) => h.slice(i, i + 2).repeat(2)).join('').toUpperCase();
}

function fromFdxColor(c: string | null): string | undefined {
  if (!c) return undefined;
  const h = c.replace('#', '');
  if (h.length === 12) return '#' + [0, 4, 8].map((i) => h.slice(i, i + 2)).join('').toLowerCase();
  if (h.length === 6) return '#' + h.toLowerCase();
  return undefined;
}

export function writeFdx(input: ScriptDoc, carried: readonly CarriedAlias[] = []): string {
  const doc = withFormatCase(input);
  const revs = doc.meta.revisions?.drafts || [];
  const revIndex = new Map(revs.map((r, i) => [r.id, i + 1]));
  const locked = !!doc.meta.sceneNumbers?.locked;
  const carryIdentities = carried.some(alias => doc.meta[alias.metaKey] !== undefined);
  const out: string[] = [];
  out.push('<?xml version="1.0" encoding="UTF-8" standalone="no" ?>');
  out.push('<FinalDraft DocumentType="Script" Template="No" Version="5">');
  out.push('  <Content>');
  const fmt = resolveFormat(doc.meta);
  const para = (l: Line, extra = '') => {
    const t = (Object.hasOwn(TYPE_TO_FDX, l.type) ? TYPE_TO_FDX[l.type] : undefined) || (Object.hasOwn(fmt.elements, l.type) ? fmt.elements[l.type].label : undefined) || l.type;
    const attrs: string[] = [];
    if (l.type === 'centered') attrs.push('Alignment="Center"');
    if (l.type === 'pagebreak') attrs.push('StartsNewPage="Yes"');
    if (l.type === 'scene' && l.sceneNumber && locked) attrs.push(`Number="${xmlEscape(l.sceneNumber)}"`);
    if (l.type === 'section' && l.level) attrs.push(`InkwellLevel="${l.level}"`);
    if (l.ml != null) attrs.push(`InkwellML="${l.ml}"`);
    if (l.mr != null) attrs.push(`InkwellMR="${l.mr}"`);
    if (l.omitted) attrs.push('InkwellOmitted="Yes"');
    // Final Draft shows "OMITTED"; the real heading rides along so restoring the scene brings it back
    if (l.type === 'scene' && l.omitted && l.runs.length) attrs.push(`InkwellHeading="${xmlEscape(JSON.stringify(l.runs))}"`);
    attrs.push(`Type="${xmlEscape(t)}"`);
    const inner: string[] = [];
    if (l.type === 'scene' && l.color) inner.push(`<SceneProperties Color="${fdxColor(l.color)}" Title=""/>`);
    const runs = l.type === 'scene' && l.omitted ? [{ text: 'OMITTED' }] : l.runs;
    for (const r of runs) inner.push(textEl(r, revIndex));
    if (!runs.length) inner.push('<Text></Text>');
    return `    <Paragraph ${attrs.join(' ')}${extra}${carryIdentities ? ` InkwellSourceId="${xmlEscape(l.id)}"` : ''}>${inner.join('')}</Paragraph>`;
  };
  for (const b of doc.blocks) {
    if (b.kind === 'line') out.push(para(b));
    else if (b.variant === 'dual') {
      out.push('    <Paragraph Type="Character">');
      out.push('      <DualDialogue>');
      for (const col of b.columns) for (const l of col) out.push('  ' + para(l));
      out.push('      </DualDialogue>');
      out.push('    </Paragraph>');
    } else {
      b.columns.forEach((col, ci) => {
        for (const l of col) out.push(para(l, ` InkwellColumns="${b.variant}:${b.id}:${ci}:${b.columns.length}"`));
      });
    }
  }
  out.push('  </Content>');

  // Title page
  const tp = doc.meta.titlePage || {};
  const tpPara = (text: string, field: string, align = 'Center', spaceBefore = 0) =>
    `      <Paragraph Alignment="${align}" InkwellField="${field}" SpaceBefore="${spaceBefore}" Type="Text">${text
      .split('\n')
      .map((t) => `<Text>${xmlEscape(t)}</Text>`)
      .join('<Text>\n</Text>')}</Paragraph>`;
  out.push('  <TitlePage>');
  out.push('    <Content>');
  if (tp.title) out.push(tpPara(tp.title, 'title', 'Center', 216));
  if (tp.credit) out.push(tpPara(tp.credit, 'credit', 'Center', 24));
  if (tp.authors) out.push(tpPara(tp.authors, 'authors', 'Center', 12));
  if (tp.source) out.push(tpPara(tp.source, 'source', 'Center', 24));
  if (tp.notes) out.push(tpPara(tp.notes, 'notes', 'Center', 24));
  if (tp.draftDate) out.push(tpPara(tp.draftDate, 'draftDate', 'Right', 144));
  if (tp.contact) out.push(tpPara(tp.contact, 'contact', 'Left', 12));
  if (tp.copyright) out.push(tpPara(tp.copyright, 'copyright', 'Left', 12));
  for (const [k, v] of Object.entries(tp.extra || {})) out.push(tpPara(`${k}: ${v}`, 'extra', 'Left', 12));
  out.push('    </Content>');
  out.push('  </TitlePage>');

  // Element settings (so Final Draft shows our margins)
  const f = fmt;
  out.push('  <ElementSettings>');
  const seen = new Set<string>();
  for (const id of f.order) {
    const e = f.elements[id];
    const name = (Object.hasOwn(TYPE_TO_FDX, id) ? TYPE_TO_FDX[id] : undefined) || e.label;
    if (seen.has(name) || id === 'pagebreak' || id === 'centered') continue;
    seen.add(name);
    out.push(elementSettings(name, e, f.page.pageWidth));
  }
  out.push('  </ElementSettings>');

  if (revs.length) {
    const active = doc.meta.revisions?.current ? revIndex.get(doc.meta.revisions.current) : revs.length;
    out.push(`  <Revisions ActiveSet="1" Location="">`);
    revs.forEach((r, i) => {
      out.push(
        `    <Revision Color="${fdxColor(r.color)}" FullRevision="false" ID="${i + 1}" Mark="${xmlEscape(doc.meta.revisions?.mark || '*')}" Name="${xmlEscape(r.name)}" PageColor="${fdxColor(r.color)}" Style="" InkwellId="${xmlEscape(r.id)}" InkwellDate="${xmlEscape(r.date)}"${i + 1 === active ? ' InkwellActive="Yes"' : ''}/>`,
      );
    });
    out.push('  </Revisions>');
  }
  out.push(`  <InkwellMeta Template="${xmlEscape(doc.meta.template)}" Lang="${xmlEscape(doc.meta.lang || 'en')}" SceneNumbers="${doc.meta.sceneNumbers?.show === false ? 'Hide' : 'Show'}"/>`);
  // tag definitions, so tagged runs (and the breakdown built from them) survive a round trip
  const tagDefs = doc.meta.tags || [];
  if (tagDefs.length) {
    out.push('  <InkwellTagDefs>');
    for (const t of tagDefs) {
      out.push(
        `    <TagDef Id="${xmlEscape(t.id)}" Name="${xmlEscape(t.name)}" Color="${xmlEscape(t.color)}"${t.category ? ` Category="${xmlEscape(t.category)}"` : ''}${t.element ? ' Element="Yes"' : ''}${t.elementId ? ` ElementId="${xmlEscape(t.elementId)}"` : ''}/>`,
      );
    }
    out.push('  </InkwellTagDefs>');
  }
  for (const { metaKey, xmlKey } of [CARRIED_ENVELOPE_ALIAS, CARRIED_ASSETS_ALIAS, ...carried])
    if (doc.meta[metaKey]) out.push(`  <${xmlKey}>${xmlEscape(JSON.stringify(doc.meta[metaKey]))}</${xmlKey}>`);
  out.push('</FinalDraft>');
  return out.join('\n') + '\n';
}

function elementSettings(name: string, e: ElementFormat, pageWidth: number): string {
  const style = [e.bold && 'Bold', e.italic && 'Italic', e.underline && 'Underline', e.uppercase && 'AllCaps'].filter(Boolean).join('+');
  const align = e.align === 'center' ? 'Center' : e.align === 'right' ? 'Right' : 'Left';
  return `    <ElementSettings Type="${xmlEscape(name)}"><FontSpec Font="Courier Prime" Size="12" Style="${style}"/><ParagraphSpec Alignment="${align}" FirstIndent="0.00" Leading="Regular" LeftIndent="${e.marginLeft.toFixed(2)}" RightIndent="${(e.marginLeft + e.width).toFixed(2)}" SpaceBefore="${e.spaceBefore * 12}" Spacing="${e.lineSpacing || 1}" StartsNewPage="${e.pageBreakBefore ? 'Yes' : 'No'}"/></ElementSettings>`;
  void pageWidth;
}

// ---------------------------------------------------------------------------
// Parse

type El = import('@xmldom/xmldom').Element;

function children(el: El, name?: string): El[] {
  const out: El[] = [];
  for (let n = el.firstChild; n; n = n.nextSibling) if (n.nodeType === 1 && (!name || (n as El).nodeName === name)) out.push(n as El);
  return out;
}

export function parseFdx(xml: string, opts: { genId?: () => string } = {}, carried: readonly CarriedAlias[] = []): ScriptDoc {
  const gen = opts.genId || (() => newId());
  const dom = new DOMParser().parseFromString(xml, 'text/xml');
  const root = dom.documentElement as unknown as El;
  if (!root || root.nodeName !== 'FinalDraft') throw new Error('Not a Final Draft (.fdx) file');
  const doc = emptyDoc('feature');

  // revisions
  const revMap = new Map<string, string>();
  const revEl = children(root, 'Revisions')[0];
  if (revEl) {
    const drafts: RevisionDraft[] = [];
    let active: string | undefined;
    for (const r of children(revEl, 'Revision')) {
      const id = r.getAttribute('InkwellId') || `rev${r.getAttribute('ID')}`;
      revMap.set(r.getAttribute('ID') || '', id);
      drafts.push({ id, name: r.getAttribute('Name') || 'Revision', color: fromFdxColor(r.getAttribute('Color')) || '#a0c4ff', date: r.getAttribute('InkwellDate') || '' });
      if (r.getAttribute('InkwellActive') === 'Yes') active = id;
    }
    doc.meta.revisions = { drafts, mark: '*', ...(active ? { current: active } : {}) };
  }
  const metaEl = children(root, 'InkwellMeta')[0];
  if (metaEl) {
    doc.meta.template = metaEl.getAttribute('Template') || 'feature';
    doc.meta.lang = metaEl.getAttribute('Lang') || 'en';
  }
  const tagDefsEl = children(root, 'InkwellTagDefs')[0];
  if (tagDefsEl) {
    const tags: TagDef[] = [];
    const seen = new Set<string>();
    for (const t of children(tagDefsEl, 'TagDef')) {
      const id = t.getAttribute('Id') || '';
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const def: TagDef = { ...(t.getAttribute('ElementId') ? { elementId: t.getAttribute('ElementId')! } : {}), id, name: t.getAttribute('Name') || id, color: t.getAttribute('Color') || '#8b949e' };
      const category = t.getAttribute('Category');
      if (category) def.category = category;
      if (t.getAttribute('Element') === 'Yes') def.element = true;
      tags.push(def);
    }
    if (tags.length) doc.meta.tags = tags;
  }
  for (const { metaKey, xmlKey } of [CARRIED_ENVELOPE_ALIAS, CARRIED_ASSETS_ALIAS, ...carried]) {
    const [el, duplicate] = children(root, xmlKey);
    if (duplicate) throw new Error(`Duplicate ${xmlKey} block.`);
    if (el) {
      try { doc.meta[metaKey] = JSON.parse(el.textContent || ''); }
      catch { throw new Error(`Invalid ${xmlKey} block.`); }
    }
  }

  // custom element types from ElementSettings
  const known = new Set(Object.keys(FDX_TO_TYPE));
  const customTypes: ElementFormat[] = [];
  const es = children(root, 'ElementSettings')[0];
  if (es) {
    for (const s of children(es, 'ElementSettings')) {
      const name = s.getAttribute('Type') || '';
      if (known.has(name.toLowerCase())) continue;
      const ps = children(s, 'ParagraphSpec')[0];
      const fs = children(s, 'FontSpec')[0];
      const left = parseFloat(ps?.getAttribute('LeftIndent') || '1.5');
      const right = parseFloat(ps?.getAttribute('RightIndent') || '7.5');
      const style = fs?.getAttribute('Style') || '';
      customTypes.push({
        id: slug(name),
        label: name,
        marginLeft: left,
        width: Math.max(0.5, right - left),
        spaceBefore: Math.round(parseFloat(ps?.getAttribute('SpaceBefore') || '12') / 12),
        uppercase: /AllCaps/.test(style),
        bold: /Bold/.test(style),
        italic: /Italic/.test(style),
        underline: /Underline/.test(style),
        align: ((ps?.getAttribute('Alignment') || 'Left').toLowerCase() as 'left'),
        custom: true,
      });
    }
  }
  if (customTypes.length) doc.meta.customTypes = customTypes;
  const typeFor = (fdxType: string): string => (Object.hasOwn(FDX_TO_TYPE, fdxType.toLowerCase()) ? FDX_TO_TYPE[fdxType.toLowerCase()] : undefined) || (customTypes.find((c) => c.label.toLowerCase() === fdxType.toLowerCase())?.id ?? 'action');

  const readRuns = (p: El): TextRun[] => {
    const runs: TextRun[] = [];
    for (const t of children(p, 'Text')) {
      const style = t.getAttribute('Style') || '';
      const r: TextRun = { text: t.textContent || '' };
      if (/Bold/.test(style)) r.bold = true;
      if (/Italic/.test(style)) r.italic = true;
      if (/Underline/.test(style)) r.underline = true;
      const rid = t.getAttribute('RevisionID');
      if (rid && revMap.has(rid)) r.rev = revMap.get(rid);
      if (t.getAttribute('InkwellDeleted') === 'Yes') r.del = true;
      const tags = t.getAttribute('InkwellTags');
      if (tags) r.tags = tags.split(',');
      runs.push(r);
    }
    return normalizeRuns(runs);
  };
  const sourceIds = new Map<string, string>();
  const ambiguous = new Set<string>();
  const readLine = (p: El): Line => {
    const fdxType = p.getAttribute('Type') || 'Action';
    let type = typeFor(fdxType);
    if (p.getAttribute('Alignment') === 'Center' && type === 'action') type = 'centered';
    const line: Line = { kind: 'line', id: gen(), type, runs: readRuns(p) };
    const sourceId = p.getAttribute('InkwellSourceId');
    if (sourceId && sourceId.length <= 120 && !ambiguous.has(sourceId)) {
      if (sourceIds.has(sourceId)) { sourceIds.delete(sourceId); ambiguous.add(sourceId); }
      else sourceIds.set(sourceId, line.id);
    }
    if (p.getAttribute('StartsNewPage') === 'Yes' && type === 'centered') line.type = 'pagebreak';
    if (p.getAttribute('StartsNewPage') === 'Yes' && type === 'action' && !lineText(line)) line.type = 'pagebreak';
    const num = p.getAttribute('Number');
    if (num && type === 'scene') line.sceneNumber = num;
    const lvl = p.getAttribute('InkwellLevel');
    if (lvl) line.level = +lvl;
    else if (type === 'section') line.level = /outline (\d)/i.test(fdxType) ? +fdxType.slice(-1) : 1;
    const ml = p.getAttribute('InkwellML');
    const mr = p.getAttribute('InkwellMR');
    if (ml) line.ml = +ml;
    if (mr) line.mr = +mr;
    if (type === 'scene' && (p.getAttribute('InkwellOmitted') === 'Yes' || /^OMITTED$/i.test(lineText(line).trim()))) {
      line.omitted = true;
      line.runs = [];
      const kept = p.getAttribute('InkwellHeading');
      if (kept) {
        try {
          const runs = JSON.parse(kept);
          // checked run by run when the file is imported (formats/clean.ts)
          if (Array.isArray(runs)) line.runs = runs as TextRun[];
        } catch {
          /* a damaged attribute leaves the heading empty, as before */
        }
      }
    }
    const sp = children(p, 'SceneProperties')[0];
    if (sp) {
      const c = fromFdxColor(sp.getAttribute('Color'));
      if (c) line.color = c;
    }
    return line;
  };

  const blocks: Block[] = [];
  let anyNumber = false;
  const content = children(root, 'Content')[0];
  const colGroups = new Map<string, ColumnsBlock>();
  if (content) {
    for (const p of children(content, 'Paragraph')) {
      const dd = children(p, 'DualDialogue')[0];
      if (dd) {
        const cols: Line[][] = [];
        for (const q of children(dd, 'Paragraph')) {
          const l = readLine(q);
          if (l.type === 'character' || cols.length === 0) cols.push([]);
          cols[cols.length - 1].push(l);
        }
        // Final Draft only supports two speakers; extra speakers join the right column
        const right = cols.slice(1).flat();
        blocks.push({ kind: 'columns', id: gen(), variant: 'dual', columns: [cols[0] || [], right] });
        continue;
      }
      const l = readLine(p);
      if (l.sceneNumber) anyNumber = true;
      const colAttr = p.getAttribute('InkwellColumns');
      if (colAttr) {
        const [variant, gid, ci, count] = colAttr.split(':');
        let g = colGroups.get(gid);
        if (!g) {
          g = { kind: 'columns', id: gen(), variant: variant as ColumnsBlock['variant'], columns: Array.from({ length: +count || 2 }, () => []) };
          colGroups.set(gid, g);
          blocks.push(g);
        }
        g.columns[+ci].push(l);
        continue;
      }
      // Final Draft scene summaries become synopsis lines after the heading
      const sp = children(p, 'SceneProperties')[0];
      blocks.push(l);
      const summary = sp && children(sp, 'Summary')[0];
      if (summary) {
        for (const sq of children(summary, 'Paragraph')) {
          const t = lineText({ kind: 'line', id: '', type: 'synopsis', runs: readRuns(sq) });
          if (t.trim()) blocks.push({ kind: 'line', id: gen(), type: 'synopsis', runs: [{ text: t }] });
        }
      }
    }
  }
  doc.blocks = blocks;
  if (anyNumber) doc.meta.sceneNumbers = { show: metaEl?.getAttribute('SceneNumbers') !== 'Hide', locked: true };

  // title page
  const tpEl = children(root, 'TitlePage')[0];
  if (tpEl) doc.meta.titlePage = parseTitlePage(tpEl, readRuns);
  rememberLineMapping(doc, sourceIds);
  return doc;
}

function parseTitlePage(tpEl: El, readRuns: (p: El) => TextRun[]): TitlePage {
  const tp: TitlePage = {};
  const content = children(tpEl, 'Content')[0];
  if (!content) return tp;
  const paras = children(content, 'Paragraph').map((p) => ({
    field: p.getAttribute('InkwellField'),
    align: (p.getAttribute('Alignment') || 'Left').toLowerCase(),
    text: readRuns(p).map((r) => r.text).join('').trim(),
  }));
  const extra: Record<string, string> = {};
  if (paras.some((p) => p.field)) {
    for (const p of paras) {
      if (!p.field || !p.text) continue;
      if (p.field === 'extra') {
        const m = p.text.match(/^([^:]+):\s*([\s\S]*)$/);
        if (m) extra[m[1]] = m[2];
      } else (tp as Record<string, string>)[p.field] = p.text;
    }
    if (Object.keys(extra).length) tp.extra = extra;
    return tp;
  }
  // heuristic for real Final Draft files
  const nonEmpty = paras.filter((p) => p.text);
  const centered = nonEmpty.filter((p) => p.align === 'center');
  let i = 0;
  if (centered[i]) tp.title = centered[i++].text;
  if (centered[i] && /^(written|screenplay|teleplay|story)?\s*by\b|^by$/i.test(centered[i].text)) tp.credit = centered[i++].text;
  if (centered[i] && !/based on/i.test(centered[i].text)) tp.authors = centered[i++].text;
  const rest = centered.slice(i).map((p) => p.text);
  const src = rest.find((t) => /based on/i.test(t));
  if (src) tp.source = src;
  const left = nonEmpty.filter((p) => p.align !== 'center');
  const date = left.find((p) => /\d{1,4}[/.-]\d{1,2}|draft|20\d\d|19\d\d/i.test(p.text) && p.align === 'right');
  if (date) tp.draftDate = date.text;
  const contact = left.filter((p) => p !== date).map((p) => p.text);
  if (contact.length) tp.contact = contact.join('\n');
  return tp;
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'custom';
}
