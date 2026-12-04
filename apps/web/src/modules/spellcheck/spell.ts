import { Plugin, PluginKey } from 'prosemirror-state';
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view';
import type { Node as PMNode } from 'prosemirror-model';
import { screenplaySchema as schema, characterName } from '@inkwell/shared/kernel';

type Worker_ = Worker;
let worker: Worker_ | null = null;
let seq = 0;
const pending = new Map<number, (v: unknown) => void>();

function getWorker(): Worker_ {
  if (!worker) {
    worker = new Worker(new URL('./spell.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => {
      const m = e.data;
      if (m.id != null && pending.has(m.id)) {
        pending.get(m.id)!(m);
        pending.delete(m.id);
      }
    };
  }
  return worker;
}

function ask<T>(msg: Record<string, unknown>): Promise<T> {
  const id = ++seq;
  return new Promise((res) => {
    pending.set(id, res as (v: unknown) => void);
    getWorker().postMessage({ ...msg, id });
  });
}

export function initSpell(lang: string, dictionary: string[]) {
  getWorker().postMessage({ type: 'init', lang, dictionary });
}
export function addWord(word: string) {
  getWorker().postMessage({ type: 'add', word });
}
export async function suggest(word: string): Promise<string[]> {
  const r = await ask<{ list: string[] }>({ type: 'suggest', word });
  return r.list;
}

export const spellKey = new PluginKey<{ deco: DecorationSet; bad: Set<string>; version: number }>('spell');
const WORD = /[\p{L}][\p{L}'’]*[\p{L}]|[\p{L}]/gu;
const SKIP_TYPES = new Set(['character', 'pagebreak', 'transition']);

function wordsIn(doc: PMNode, names: Set<string>): Set<string> {
  const out = new Set<string>();
  doc.descendants((n) => {
    if (n.type !== schema.nodes.line) return true;
    if (SKIP_TYPES.has(n.attrs.type)) return false;
    const t = n.textContent;
    for (const m of t.matchAll(WORD)) {
      const w = m[0].replace(/’/g, "'");
      if (w.length < 2 || names.has(w.toUpperCase())) continue;
      if (n.attrs.type === 'scene' && w === w.toUpperCase() && /^(INT|EXT|EST|I|E)$/.test(w)) continue;
      out.add(w);
    }
    return false;
  });
  return out;
}

function build(doc: PMNode, bad: Set<string>): DecorationSet {
  if (!bad.size) return DecorationSet.empty;
  const decos: Decoration[] = [];
  doc.descendants((n, pos) => {
    if (n.type !== schema.nodes.line) return true;
    if (SKIP_TYPES.has(n.attrs.type)) return false;
    const t = n.textContent;
    for (const m of t.matchAll(WORD)) {
      const w = m[0].replace(/’/g, "'");
      if (bad.has(w)) decos.push(Decoration.inline(pos + 1 + m.index!, pos + 1 + m.index! + m[0].length, { class: 'misspelled', 'data-word': w }, { word: w }));
    }
    return false;
  });
  return DecorationSet.create(doc, decos);
}

export function spellPlugin(opts: { enabled: () => boolean; lang: () => string; onContext: (view: EditorView, word: string, from: number, to: number, x: number, y: number) => void }) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const run = async (view: EditorView) => {
    timer = null;
    if (!opts.enabled()) {
      if (spellKey.getState(view.state)?.bad.size) view.dispatch(view.state.tr.setMeta(spellKey, { bad: new Set() }));
      return;
    }
    const doc = view.state.doc;
    const names = new Set<string>();
    doc.descendants((n) => {
      if (n.type === schema.nodes.line && n.attrs.type === 'character') for (const p of characterName(n.textContent).split(/\s+/)) names.add(p);
      return n.type !== schema.nodes.line;
    });
    const words = [...wordsIn(doc, names)];
    const r = await ask<{ bad: string[] }>({ type: 'check', words, lang: opts.lang() });
    if ((view as unknown as { isDestroyed: boolean }).isDestroyed) return;
    view.dispatch(view.state.tr.setMeta(spellKey, { bad: new Set(r.bad) }).setMeta('addToHistory', false));
  };
  const open = (view: EditorView, pos: number, x: number, y: number, word?: string) => {
    if (!opts.enabled()) return false;
    const range = spellKey.getState(view.state)?.deco.find(pos, pos, spec => !word || spec.word === word)
      .find(decoration => decoration.from <= pos && pos <= decoration.to);
    if (!range) return false;
    opts.onContext(view, range.spec.word, range.from, range.to, x, y);
    return true;
  };
  return new Plugin({
    key: spellKey,
    state: {
      init: () => ({ deco: DecorationSet.empty, bad: new Set<string>(), version: 0 }),
      apply(tr, prev) {
        const m = tr.getMeta(spellKey);
        if (m) return { deco: build(tr.doc, m.bad), bad: m.bad, version: prev.version + 1 };
        if (tr.docChanged) return { ...prev, deco: prev.deco.map(tr.mapping, tr.doc) };
        return prev;
      },
    },
    props: {
      decorations: (s) => spellKey.getState(s)?.deco,
      handleKeyDown(view, event) {
        if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return false;
        const pos = view.state.selection.head;
        const caret = view.coordsAtPos(pos);
        return open(view, pos, caret.left, caret.bottom);
      },
      handleDOMEvents: {
        contextmenu(view, event) {
          if (event.shiftKey || !(event.target instanceof Element)) return false;
          const el = event.target.closest('.misspelled');
          if (!el) return false;
          const pos = view.posAtDOM(el, 0);
          if (!open(view, pos, event.clientX, event.clientY, el.getAttribute('data-word') ?? undefined)) return false;
          event.preventDefault();
          return true;
        },
      },
    },
    view(view) {
      initSpell(opts.lang(), []);
      timer = setTimeout(() => run(view), 600);
      return {
        update(v, prev) {
          if (v.state.doc === prev.doc && !v.state.tr.getMeta('respell')) return;
          if (timer) clearTimeout(timer);
          timer = setTimeout(() => run(v), 700);
        },
        destroy() {
          if (timer) clearTimeout(timer);
        },
      };
    },
  });
}

export function respell(view: EditorView) {
  // trigger a recheck by a no-op meta transaction handled in the view (doc unchanged): re-run directly
  view.dispatch(view.state.tr.setMeta(spellKey, { bad: new Set(spellKey.getState(view.state)?.bad || []) }));
}
