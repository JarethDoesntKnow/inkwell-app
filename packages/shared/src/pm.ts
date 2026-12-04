/**
 * ProseMirror schema for screenplays, shared by the browser editor and the
 * server (which reads/writes the same Yjs documents through y-prosemirror).
 *
 * Every screenplay line is a single `line` node whose `type` attribute holds
 * the element type. That keeps custom line types trivial (no schema change)
 * and makes Tab/Enter element cycling a simple attribute change.
 */
import { Schema, type Node as PMNode, type MarkSpec, type NodeSpec } from 'prosemirror-model';
import { type Block, type ColumnsBlock, type Line, type ScriptDoc, type ScriptMeta, type TextRun, normalizeRuns } from './model.js';

const lineAttrs = {
  id: { default: null },
  type: { default: 'action' },
  sceneNumber: { default: null },
  omitted: { default: false },
  color: { default: null },
  level: { default: null },
  ml: { default: null },
  mr: { default: null },
  lockedBy: { default: null },
  revLine: { default: null },
  revType: { default: null },
  revOmit: { default: null },
};

const nodes: Record<string, NodeSpec> = {
  doc: { content: '(line | columns)+' },
  line: {
    content: 'text*',
    attrs: lineAttrs,
    defining: true,
    parseDOM: [
      {
        tag: 'p[data-type]',
        getAttrs: (dom) => {
          const el = dom as HTMLElement;
          return { type: el.getAttribute('data-type') || 'action', id: null };
        },
      },
      { tag: 'p', getAttrs: () => ({ type: 'action' }) },
    ],
    toDOM: (node) => [
      'p',
      {
        class: `el el-${node.attrs.type}${node.attrs.lockedBy ? ' locked' : ''}${node.attrs.omitted ? ' omitted' : ''}`,
        'data-type': node.attrs.type,
        'data-id': node.attrs.id,
        ...(node.attrs.level ? { 'data-level': node.attrs.level } : {}),
        ...(node.attrs.color ? { 'data-color': node.attrs.color } : {}),
      },
      0,
    ],
  },
  columns: {
    content: 'column+',
    attrs: { id: { default: null }, variant: { default: 'dual' } },
    isolating: true,
    parseDOM: [{ tag: 'div.columns', getAttrs: (dom) => ({ variant: (dom as HTMLElement).getAttribute('data-variant') || 'dual' }) }],
    toDOM: (node) => ['div', { class: `columns columns-${node.attrs.variant}`, 'data-variant': node.attrs.variant, 'data-id': node.attrs.id }, 0],
  },
  column: {
    content: 'line+',
    isolating: true,
    parseDOM: [{ tag: 'div.column' }],
    toDOM: () => ['div', { class: 'column' }, 0],
  },
  text: {},
};

const marks: Record<string, MarkSpec> = {
  bold: { parseDOM: [{ tag: 'strong' }, { tag: 'b' }], toDOM: () => ['strong', 0] },
  italic: { parseDOM: [{ tag: 'em' }, { tag: 'i' }], toDOM: () => ['em', 0] },
  underline: { parseDOM: [{ tag: 'u' }], toDOM: () => ['u', 0] },
  /** Text inserted or changed while revision draft `id` was active. */
  rev: {
    attrs: { id: {} },
    inclusive: true,
    parseDOM: [{ tag: 'span.rev', getAttrs: (dom) => ({ id: (dom as HTMLElement).getAttribute('data-rev') }) }],
    toDOM: (m) => ['span', { class: 'rev', 'data-rev': m.attrs.id }, 0],
  },
  /** Text deleted while revision tracking was on. */
  del: {
    attrs: { rev: { default: null } },
    inclusive: false,
    parseDOM: [{ tag: 'span.del' }],
    toDOM: (m) => ['span', { class: 'del', 'data-rev': m.attrs.rev }, 0],
  },
  /** Tagger tag (several tags may overlap). */
  tag: {
    attrs: { id: {} },
    excludes: '',
    inclusive: false,
    parseDOM: [{ tag: 'span.tag', getAttrs: (dom) => ({ id: (dom as HTMLElement).getAttribute('data-tag') }) }],
    toDOM: (m) => ['span', { class: 'tag', 'data-tag': m.attrs.id }, 0],
  },
};

export const screenplaySchema = new Schema({ nodes, marks });

// ---------------------------------------------------------------------------
// ProseMirror JSON <-> ScriptDoc

export interface PMJSON {
  type: string;
  attrs?: Record<string, unknown>;
  content?: PMJSON[];
  text?: string;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
}

// Live collaboration attributes may be objects without coercion methods.
const attributeString = (value: unknown): string => typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : '';
const attributeNumber = (value: unknown): number => typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : 0;

function lineFromJson(n: PMJSON, fallbackId: () => string): Line {
  const a = (n.attrs || {}) as Record<string, unknown>;
  const runs: TextRun[] = [];
  for (const t of n.content || []) {
    if (t.type !== 'text' || !t.text) continue;
    const r: TextRun = { text: t.text };
    const tags: string[] = [];
    // text struck in a later draft belongs to that draft (the latest change)
    let delRev: string | null = null;
    for (const m of t.marks || []) {
      const name = m.type.replace(/--.*$/, '');
      if (name === 'bold') r.bold = true;
      else if (name === 'italic') r.italic = true;
      else if (name === 'underline') r.underline = true;
      else if (name === 'rev') r.rev = attributeString(m.attrs?.id ?? '');
      else if (name === 'del') {
        r.del = true;
        if (m.attrs?.rev) delRev = attributeString(m.attrs.rev);
      } else if (name === 'tag' && m.attrs?.id) tags.push(attributeString(m.attrs.id));
    }
    if (delRev) r.rev = delRev;
    if (tags.length) r.tags = tags.sort();
    runs.push(r);
  }
  const line: Line = { kind: 'line', id: attributeString(a.id) || fallbackId(), type: attributeString(a.type) || 'action', runs: normalizeRuns(runs) };
  if (a.sceneNumber) line.sceneNumber = attributeString(a.sceneNumber);
  if (a.omitted) line.omitted = true;
  if (a.color) line.color = attributeString(a.color);
  if (a.level != null) line.level = attributeNumber(a.level);
  if (a.ml != null) line.ml = attributeNumber(a.ml);
  if (a.mr != null) line.mr = attributeNumber(a.mr);
  if (a.lockedBy) line.lockedBy = attributeString(a.lockedBy);
  if (a.revLine) line.revLine = attributeString(a.revLine);
  if (a.revType) line.revType = attributeString(a.revType);
  if (a.revOmit) line.revOmit = attributeString(a.revOmit);
  return line;
}

export function pmJsonToBlocks(json: PMJSON): Block[] {
  let n = 0;
  const fb = () => `anon${++n}`;
  const blocks: Block[] = [];
  for (const c of json.content || []) {
    if (c.type === 'line') blocks.push(lineFromJson(c, fb));
    else if (c.type === 'columns') {
      const cols = (c.content || []).map((col) => (col.content || []).map((l) => lineFromJson(l, fb)));
      blocks.push({ kind: 'columns', id: (c.attrs?.id as string) || fb(), variant: ((c.attrs?.variant as string) || 'dual') as ColumnsBlock['variant'], columns: cols });
    }
  }
  return blocks;
}

function runToJson(r: TextRun): PMJSON {
  const marks: PMJSON['marks'] = [];
  if (r.bold) marks.push({ type: 'bold' });
  if (r.italic) marks.push({ type: 'italic' });
  if (r.underline) marks.push({ type: 'underline' });
  if (r.rev && !r.del) marks.push({ type: 'rev', attrs: { id: r.rev } });
  if (r.del) marks.push({ type: 'del', attrs: { rev: r.rev || null } });
  for (const t of r.tags || []) marks.push({ type: 'tag', attrs: { id: t } });
  return { type: 'text', text: r.text, ...(marks.length ? { marks } : {}) };
}

export function lineToJson(l: Line): PMJSON {
  return {
    type: 'line',
    attrs: {
      id: l.id,
      type: l.type,
      sceneNumber: l.sceneNumber ?? null,
      omitted: !!l.omitted,
      color: l.color ?? null,
      level: l.level ?? null,
      ml: l.ml ?? null,
      mr: l.mr ?? null,
      lockedBy: l.lockedBy ?? null,
      revLine: l.revLine ?? null,
      revType: l.revType ?? null,
      revOmit: l.revOmit ?? null,
    },
    content: l.runs.filter((r) => r.text).map(runToJson),
  };
}

export function blocksToPmJson(blocks: Block[]): PMJSON {
  const content: PMJSON[] = blocks.map((b) =>
    b.kind === 'line'
      ? lineToJson(b)
      : { type: 'columns', attrs: { id: b.id, variant: b.variant }, content: b.columns.map((c) => ({ type: 'column', content: (c.length ? c : [{ kind: 'line', id: b.id + 'c', type: 'dialogue', runs: [] } as Line]).map(lineToJson) })) },
  );
  if (!content.length) content.push(lineToJson({ kind: 'line', id: 'first', type: 'scene', runs: [] }));
  return { type: 'doc', content };
}

/** Build a ScriptDoc from a ProseMirror document node + meta. */
export function pmDocToScript(doc: PMNode, meta: ScriptMeta): ScriptDoc {
  return { meta, blocks: pmJsonToBlocks(doc.toJSON() as PMJSON) };
}
