import type { FilterSpec, ScriptDoc } from '@inkwell/shared/kernel';
import { paginate, type BreakInfo, type Layout } from '@inkwell/shared/modules/pagination';
import { Plugin, PluginKey, type EditorState } from 'prosemirror-state';
import { Mapping } from 'prosemirror-transform';
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view';
import type { Node as PMNode } from 'prosemirror-model';
import { type ScriptMeta, pmDocToScript, screenplaySchema as schema } from '@inkwell/shared/kernel';
import { elementFormat, langStrings } from '@inkwell/shared/modules/formatting';
import { revisionDateLabel } from '@inkwell/shared/kernel';

export interface PageViewOptions {
  getMeta: () => ScriptMeta;
  pageView: () => boolean;
  includeDeleted: () => boolean;
  filter: () => FilterSpec | null;
  visibleBlocks?: (script: ScriptDoc, filter: FilterSpec) => Set<string>;
  focusMode: () => boolean;
  me: () => string;
  onLayout: (layout: Layout, state: EditorState) => void;
  /** Locked-page anchors whose block was deleted get moved to the next surviving block. */
  onAnchorsMoved?: (anchors: NonNullable<ScriptMeta['lockedPages']>['anchors']) => void;
}

interface PState {
  deco: DecorationSet;
  layout: Layout | null;
  bump: number;
}

export const paginationKey = new PluginKey<PState>('pagination');

/** Map a plain-text offset (deleted text skipped unless included) to a document position inside a line. */
function textPos(node: PMNode, nodePos: number, offset: number, includeDeleted: boolean): number {
  let count = 0;
  let pos = nodePos + 1;
  let result = -1;
  node.forEach((child, childOffset) => {
    if (result >= 0) return;
    const isDel = child.marks.some((m) => m.type === schema.marks.del);
    const len = child.text?.length || 0;
    if (isDel && !includeDeleted) return;
    if (count + len >= offset) {
      result = nodePos + 1 + childOffset + (offset - count);
      return;
    }
    count += len;
    pos = nodePos + 1 + childOffset + len;
  });
  return result >= 0 ? result : pos;
}

function breakWidget(b: BreakInfo, layout: Layout, meta: ScriptMeta, inline: boolean, hostMarginLeft: number, pageIndex: number): HTMLElement {
  const f = layout.format;
  const L = layout.linesPerPage;
  const lang = langStrings(meta.lang);
  const el = document.createElement(inline ? 'span' : 'div');
  el.className = 'pm-pb' + (inline ? ' inline' : '');
  el.contentEditable = 'false';
  el.setAttribute('aria-hidden', 'true');
  if (inline) el.style.marginLeft = `-${hostMarginLeft}in`;
  const cue = elementFormat(f, 'character');
  if (layout.pages[pageIndex - 1]?.lines.some((l) => l.synthetic === 'more')) {
    const m = document.createElement('span');
    m.className = 'pb-line pb-more';
    m.style.marginLeft = `${cue.marginLeft}in`;
    m.textContent = `(${lang.more})`;
    el.appendChild(m);
  }
  const filler = document.createElement('span');
  filler.className = 'pb-fill';
  filler.style.height = `calc(${Math.max(0, L - b.used)} * 12pt + ${f.page.marginBottom}in)`;
  el.appendChild(filler);
  const gap = document.createElement('span');
  gap.className = 'pb-gap';
  el.appendChild(gap);
  const top = document.createElement('span');
  top.className = 'pb-top';
  top.style.height = `${f.page.marginTop}in`;
  const page = layout.pages[pageIndex];
  const revs = meta.revisions?.drafts || [];
  const rev = page?.revisions.map((id) => revs.find((r) => r.id === id)).filter(Boolean).sort((a, c) => revs.indexOf(a!) - revs.indexOf(c!)).pop() || (meta.revisions?.headerAllPages ? revs[revs.length - 1] : undefined);
  const head = document.createElement('span');
  head.className = 'pb-head';
  head.style.top = `${f.page.headerY}in`;
  head.style.right = `${f.page.pageWidth - f.page.pageNumberRight}in`;
  head.innerHTML = '';
  if (rev) {
    const r = document.createElement('span');
    r.className = 'pb-rev';
    r.style.setProperty('--rev-color', rev.color);
    r.textContent = `${rev.name}${rev.date ? ' ' + revisionDateLabel(rev.date) : ''}`;
    head.appendChild(r);
  }
  const num = document.createElement('span');
  num.className = 'pb-num';
  num.textContent = `${b.label}.`;
  head.appendChild(num);
  top.appendChild(head);
  el.appendChild(top);
  if (b.more) {
    const c = document.createElement('span');
    c.className = 'pb-line pb-contd';
    c.style.marginLeft = `${cue.marginLeft}in`;
    c.textContent = `${b.more.cue} (${lang.contd})`;
    el.appendChild(c);
  }
  return el;
}

function endWidget(layout: Layout): HTMLElement {
  const el = document.createElement('div');
  el.className = 'pm-end';
  el.contentEditable = 'false';
  const last = layout.pages[layout.pages.length - 1];
  el.style.height = `calc(${Math.max(0, layout.linesPerPage - (last?.used || 0))} * 12pt + ${layout.format.page.marginBottom}in)`;
  return el;
}

export function buildDecorations(state: EditorState, layout: Layout, opts: PageViewOptions, filter: FilterSpec | null): DecorationSet {
  const doc = state.doc;
  const meta = opts.getMeta();
  const decos: Decoration[] = [];
  const showNumbers = meta.sceneNumbers?.show !== false && layout.format.sceneNumberSide !== 'none';
  const me = opts.me();
  const visible = filter && filter.kind !== 'none' ? opts.visibleBlocks?.(pmDocToScript(doc, meta), filter) : null;
  const firstPrinted = layout.pages[0]?.lines[0]?.blockId;
  const linePos = new Map<string, { pos: number; node: PMNode }>();
  const curLine = (() => {
    const $f = state.selection.$from;
    for (let d = $f.depth; d > 0; d--) if ($f.node(d).type === schema.nodes.line) return $f.before(d);
    return -1;
  })();
  doc.descendants((node, pos, parent) => {
    if (node.type === schema.nodes.columns) {
      linePos.set(node.attrs.id, { pos, node });
      const colsCls: string[] = [];
      if (visible && !visible.has(node.attrs.id)) colsCls.push('filtered-out');
      if (firstPrinted && node.attrs.id === firstPrinted) colsCls.push('first-printed');
      if (colsCls.length) decos.push(Decoration.node(pos, pos + node.nodeSize, { class: colsCls.join(' ') }));
      return true;
    }
    if (node.type !== schema.nodes.line) return true;
    linePos.set(node.attrs.id, { pos, node });
    const attrs: Record<string, string> = {};
    const cls: string[] = [];
    const id = node.attrs.id as string;
    if (node.attrs.type === 'scene' && showNumbers && layout.sceneNumbers.has(id) && parent === doc) attrs['data-scene'] = layout.sceneNumbers.get(id)!;
    if (layout.contd.has(id)) cls.push('contd');
    let rev: string | null = null;
    node.forEach((t) => {
      for (const m of t.marks) {
        if (m.type === schema.marks.rev) rev = m.attrs.id;
        else if (m.type === schema.marks.del && m.attrs.rev) rev = rev || m.attrs.rev;
      }
    });
    if (!rev && node.attrs.revLine) rev = String(node.attrs.revLine).split(':')[0];
    if (!rev && node.attrs.revOmit) rev = String(node.attrs.revOmit).split(':')[0];
    if (!rev && node.attrs.revType) rev = String(node.attrs.revType).split('|').pop()!.split(':')[0];
    if (rev) {
      cls.push('has-rev');
      attrs['data-revmark'] = rev;
    }
    if (node.attrs.lockedBy) cls.push(node.attrs.lockedBy === me ? 'locked-me' : 'locked-other');
    // a line the revision removes (all words struck, or emptied in a deleted scene) takes no space in print
    {
      let words = 0;
      let struck = 0;
      node.forEach((t) => {
        if (!t.isText) return;
        words++;
        if (t.marks.some((m) => m.type === schema.marks.del)) struck++;
      });
      if (!node.attrs.omitted && ((words > 0 && words === struck) || String(node.attrs.revLine || '').endsWith(':deleted'))) cls.push('gone');
    }
    if (node.attrs.type === 'scene' && node.attrs.omitted) {
      // the placeholder text is a widget so both scene numbers stay on the heading line
      const label = langStrings(opts.getMeta().lang).omitted;
      decos.push(Decoration.widget(pos + 1, () => Object.assign(document.createElement('span'), { className: 'omitted-label', textContent: label, contentEditable: 'false' }), { side: -1, key: `om-${label}`, ignoreSelection: true }));
    }
    if (node.attrs.ml != null || node.attrs.mr != null) {
      const e = elementFormat(layout.format, node.attrs.type);
      const ml = (node.attrs.ml as number | null) ?? e.marginLeft;
      const w = node.attrs.mr != null ? layout.format.page.pageWidth - (node.attrs.mr as number) - ml : e.width + (e.marginLeft - ml);
      attrs.style = `margin-left:${ml}in;width:${Math.max(0.5, w)}in;--el-left:${ml}in`;
    }
    if (visible && parent === doc && !visible.has(id)) cls.push('filtered-out');
    if (firstPrinted && parent === doc && id === firstPrinted) cls.push('first-printed');
    if (opts.focusMode() && pos === curLine) cls.push('focus-current');
    if (cls.length) attrs.class = cls.join(' ');
    if (Object.keys(attrs).length) decos.push(Decoration.node(pos, pos + node.nodeSize, attrs));
    return false;
  });
  const pageView = opts.pageView() && !visible;
  if (pageView) {
    layout.breaks.forEach((b, k) => {
      const target = linePos.get(b.lineId) || linePos.get(b.blockId);
      if (!target) return;
      const pageIndex = k + 1;
      if (b.offset === 0 || target.node.type === schema.nodes.columns) {
        // break before a block: for nested lines put it before the columns block
        let pos = target.pos;
        const $p = doc.resolve(pos);
        if ($p.depth > 0) pos = $p.before(1);
        decos.push(Decoration.widget(pos, () => breakWidget(b, layout, meta, false, 0, pageIndex), { side: -1, key: `pb${k}-${b.label}-${b.used}-${b.more ? 'm' : ''}`, ignoreSelection: true }));
      } else {
        const pos = textPos(target.node, target.pos, b.offset, opts.includeDeleted());
        const f = elementFormat(layout.format, target.node.attrs.type);
        const ml = target.node.attrs.ml ?? f.marginLeft;
        decos.push(Decoration.widget(pos, () => breakWidget(b, layout, meta, true, ml, pageIndex), { side: -1, key: `pbi${k}-${b.label}-${b.used}`, ignoreSelection: true }));
      }
    });
    decos.push(Decoration.widget(doc.content.size, () => endWidget(layout), { side: 1, key: `end-${layout.pages.length}-${layout.pages[layout.pages.length - 1]?.used}` }));
  }
  return DecorationSet.create(doc, decos);
}

export function paginationPlugin(opts: PageViewOptions) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const compute = (view: EditorView) => {
    timer = null;
    if ((view as unknown as { isDestroyed?: boolean }).isDestroyed) return;
    const state = view.state;
    const meta = opts.getMeta();
    const script = pmDocToScript(state.doc, meta);
    const layout = paginate(script, { includeDeleted: opts.includeDeleted() });
    const deco = buildDecorations(state, layout, opts, opts.filter());
    view.dispatch(state.tr.setMeta(paginationKey, { deco, layout, bump: paginationKey.getState(state)?.bump ?? 0 }).setMeta('addToHistory', false));
    opts.onLayout(layout, view.state);
  };
  return new Plugin<PState>({
    key: paginationKey,
    appendTransaction(trs, oldState, newState) {
      const meta = opts.getMeta();
      const lp = meta.lockedPages;
      if (!lp?.locked || !lp.anchors.length || !trs.some((t) => t.docChanged) || !opts.onAnchorsMoved) return null;
      const ids = new Set<string>();
      newState.doc.forEach((n) => n.attrs.id && ids.add(n.attrs.id));
      if (lp.anchors.every((a) => ids.has(a.blockId))) return null;
      const oldPos = new Map<string, number>();
      oldState.doc.forEach((n, pos) => n.attrs.id && oldPos.set(n.attrs.id, pos));
      const mapping = new Mapping();
      for (const t of trs) mapping.appendMapping(t.mapping);
      const used = new Set(lp.anchors.filter((a) => ids.has(a.blockId)).map((a) => a.blockId));
      const anchors = lp.anchors.map((a) => {
        if (ids.has(a.blockId)) return a;
        const p = oldPos.get(a.blockId);
        if (p == null) return a;
        const np = mapping.map(p, 1);
        let found: string | null = null;
        newState.doc.forEach((n, pos) => {
          if (found == null && pos + n.nodeSize > np && n.attrs.id && !used.has(n.attrs.id)) found = n.attrs.id;
        });
        if (!found) return a;
        used.add(found);
        return { ...a, blockId: found, offset: 0 };
      });
      setTimeout(() => opts.onAnchorsMoved!(anchors), 0);
      return null;
    },
    state: {
      init: () => ({ deco: DecorationSet.empty, layout: null, bump: 0 }),
      apply(tr, prev) {
        const m = tr.getMeta(paginationKey);
        if (m) return m;
        return { deco: prev.deco.map(tr.mapping, tr.doc), layout: prev.layout, bump: prev.bump + (tr.getMeta('repaginateNow') ? 1 : 0) };
      },
    },
    props: {
      decorations(state) {
        return paginationKey.getState(state)?.deco;
      },
    },
    view(view) {
      compute(view);
      return {
        update(v, prev) {
          const force = paginationKey.getState(v.state)?.bump !== paginationKey.getState(prev)?.bump;
          if (v.state.doc === prev.doc && !force && !(opts.focusMode() && !v.state.selection.eq(prev.selection))) return;
          if (timer) clearTimeout(timer);
          const quick = v.state.doc === prev.doc;
          timer = setTimeout(() => compute(v), quick ? 30 : 140);
        },
        destroy() {
          if (timer) clearTimeout(timer);
        },
      };
    },
  });
}

/** Ask the plugin to recompute (after meta/format/filter changes). */
export function repaginate(view: EditorView) {
  view.dispatch(view.state.tr.setMeta('repaginateNow', true).setMeta('addToHistory', false));
}

/** Page index containing a document position. */
export function pageAt(layout: Layout, state: EditorState): number {
  const $f = state.selection.$from;
  let lineNode: PMNode | null = null;
  let linePosV = -1;
  for (let d = $f.depth; d > 0; d--)
    if ($f.node(d).type === schema.nodes.line) {
      lineNode = $f.node(d);
      linePosV = $f.before(d);
      break;
    }
  if (!lineNode) return 0;
  let page = layout.linePage.get(lineNode.attrs.id);
  if (page == null) {
    // non-printing line: use the next printed line's page
    let found: number | undefined;
    state.doc.nodesBetween(linePosV, state.doc.content.size, (n) => {
      if (found != null) return false;
      if (n.type === schema.nodes.line && layout.linePage.has(n.attrs.id)) found = layout.linePage.get(n.attrs.id);
      return true;
    });
    page = found ?? layout.pages.length - 1;
  }
  const off = $f.parentOffset;
  layout.breaks.forEach((b, k) => {
    if (b.lineId === lineNode!.attrs.id && b.offset > 0 && off >= b.offset) page = Math.max(page!, k + 1);
  });
  return page;
}
