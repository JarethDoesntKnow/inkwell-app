import { Plugin, PluginKey, TextSelection, type EditorState } from 'prosemirror-state';
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view';
import type { Node as PMNode } from 'prosemirror-model';
import { type Format, LANGS, langStrings } from '@inkwell/shared/modules/formatting';
import { parseHeading, screenplaySchema as schema, characterName } from '@inkwell/shared/kernel';
import { currentLine } from '../../kernel/editor/lines.js';
import { isRemote } from '../../kernel/editor/transactions.js';

// ---------------------------------------------------------------------------
// Smart typing: INT./EXT. at the start of an action line makes a scene heading,
// "(" at the start of an empty dialogue makes a parenthetical.

export function smartTypePlugin() {
  return new Plugin({
    appendTransaction(trs, _old, state) {
      if (!trs.some((t) => t.docChanged && !isRemote(t) && t.getMeta('uiEvent') !== 'paste')) return null;
      const l = currentLine(state);
      if (!l) return null;
      const text = l.node.textContent;
      const type = l.node.attrs.type;
      if (type === 'action' && /^(int|ext|est|i\/e|int\.?\/ext)\.\s?$/i.test(text) && text.length <= 9) {
        return state.tr.setNodeMarkup(l.pos, undefined, { ...l.node.attrs, type: 'scene' });
      }
      if (type === 'dialogue' && text === '(') {
        const tr = state.tr.setNodeMarkup(l.pos, undefined, { ...l.node.attrs, type: 'parenthetical' });
        tr.insertText(')', l.pos + 2);
        tr.setSelection(TextSelection.create(tr.doc, l.pos + 2));
        return tr;
      }
      return null;
    },
  });
}

// ---------------------------------------------------------------------------
// Autocomplete for character names, scene headings, times of day and transitions

export interface ACState {
  active: boolean;
  items: string[];
  index: number;
  from: number;
  to: number;
  kind: string;
}
export const acKey = new PluginKey<ACState>('autocomplete');
const AC_EMPTY: ACState = { active: false, items: [], index: 0, from: 0, to: 0, kind: '' };

export interface ACSources {
  characters: (doc: PMNode, cuePos: number) => string[];
  locations: () => string[];
  lang: () => string;
}

function suggestions(state: EditorState, src: ACSources): ACState {
  const { $from, empty } = state.selection;
  if (!empty) return AC_EMPTY;
  const l = currentLine(state);
  if (!l) return AC_EMPTY;
  if ($from.parentOffset !== l.node.content.size) return AC_EMPTY;
  const text = l.node.textContent;
  const type = l.node.attrs.type;
  const start = l.pos + 1;
  const lang = langStrings(src.lang());
  const up = text.toUpperCase();
  const pick = (cands: string[], typed: string, from: number, kind: string): ACState => {
    const t = typed.toUpperCase();
    const matching = [...new Set(cands)].filter((c) => c.toUpperCase().startsWith(t));
    const completions = matching.filter((c) => c.toUpperCase() !== t);
    const exact = kind === 'character' ? matching.find((c) => c.toUpperCase() === t) : undefined;
    const items = (exact && completions.length ? [exact, ...completions] : completions).slice(0, 8);
    return items.length ? { active: true, items, index: 0, from, to: start + text.length, kind } : AC_EMPTY;
  };
  if (type === 'character') {
    if (!text) return AC_EMPTY;
    const paren = text.lastIndexOf('(');
    if (paren >= 0 && !text.includes(')', paren)) {
      const exts = ['V.O.', 'O.S.', 'O.C.', "CONT'D", 'PRE-LAP', 'FILTERED', 'ON PHONE', 'INTO PHONE', 'SUBTITLED'].map((e) => e + ')');
      return pick(exts, text.slice(paren + 1), start + paren + 1, 'ext');
    }
    return pick(src.characters(state.doc, l.pos), text, start, 'character');
  }
  if (type === 'scene') {
    const intro = [...lang.sceneIntros, ...LANGS.en.sceneIntros].find((p) => up.startsWith(p + ' '));
    if (!intro) return pick([...lang.sceneIntros].map((x) => x + ' '), text, start, 'intro');
    const dash = text.search(/\s[-–—]\s?/);
    if (dash < 0) {
      const typed = text.slice(intro.length + 1);
      return pick(src.locations(), typed, start + intro.length + 1, 'location');
    }
    const after = text.slice(dash).replace(/^\s[-–—]\s?/, '');
    const from = start + text.length - after.length;
    return pick(lang.times, after, from, 'time');
  }
  if (type === 'transition') return pick(lang.transitions, text, start, 'transition');
  return AC_EMPTY;
}

export function autocompletePlugin(src: ACSources, getFormat: () => Format, onAccept?: (view: EditorView, kind: string) => void) {
  let dom: HTMLElement | null = null;
  let suppressed = false;
  let navigated = false;
  const render = (view: EditorView) => {
    const st = acKey.getState(view.state)!;
    if (!st.active || suppressed || !view.hasFocus()) {
      if (dom) dom.style.display = 'none';
      return;
    }
    if (!dom) {
      dom = document.createElement('div');
      dom.className = 'ac-popup';
      dom.setAttribute('role', 'listbox');
      document.body.appendChild(dom);
      dom.addEventListener('mousedown', (e) => {
        const li = (e.target as HTMLElement).closest('[data-i]');
        if (li) {
          e.preventDefault();
          accept(view, Number(li.getAttribute('data-i')));
        }
      });
    }
    const coords = view.coordsAtPos(st.from);
    dom.style.display = 'block';
    dom.style.left = `${coords.left}px`;
    dom.style.top = `${coords.bottom + 4}px`;
    dom.innerHTML = st.items.map((it, i) => `<div class="ac-item${i === st.index ? ' selected' : ''}" role="option" aria-selected="${i === st.index}" data-i="${i}">${it.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</div>`).join('') + `<div class="ac-hint">↵ / Tab to accept · Esc to dismiss</div>`;
  };
  const accept = (view: EditorView, i: number) => {
    const st = acKey.getState(view.state)!;
    const item = st.items[i];
    if (!item) return;
    if (isExactCue(view, st, item)) {
      view.dispatch(view.state.tr.setMeta(acKey, AC_EMPTY));
      return;
    }
    const tr = view.state.tr.insertText(item, st.from, st.to);
    view.dispatch(tr);
    onAccept?.(view, st.kind);
  };
  return new Plugin<ACState>({
    key: acKey,
    state: {
      init: () => AC_EMPTY,
      apply(tr, prev, _old, state) {
        const m = tr.getMeta(acKey);
        if (m) return m;
        if (!tr.docChanged && !tr.selectionSet) return prev;
        if (tr.docChanged && !isRemote(tr)) { suppressed = false; navigated = false; }
        return tr.docChanged && !isRemote(tr) ? suggestions(state, src) : tr.selectionSet ? (prev.active && state.selection.from === prev.to ? prev : AC_EMPTY) : prev;
      },
    },
    props: {
      handleKeyDown(view, e) {
        const st = acKey.getState(view.state)!;
        if (!st.active || suppressed) return false;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          navigated = true;
          const d = e.key === 'ArrowDown' ? 1 : -1;
          view.dispatch(view.state.tr.setMeta(acKey, { ...st, index: (st.index + d + st.items.length) % st.items.length }));
          return true;
        }
        // on a line with nothing typed yet, Tab and Enter keep cycling element types
        // unless the user explicitly arrowed to a suggestion
        if ((e.key === 'Tab' || e.key === 'Enter') && st.from === st.to && !currentLine(view.state)?.node.textContent && !navigated) return false;
        if (e.key === 'Enter' || e.key === 'Tab') {
          const item = st.items[st.index];
          if (isExactCue(view, st, item)) return false;
          accept(view, st.index);
          // Enter on a completed scene intro keeps typing the location; on a name, moves on
          if (e.key === 'Enter' && !(st.kind === 'intro' || st.kind === 'ext' || item.endsWith(' '))) return false;
          return true;
        }
        if (e.key === 'Escape') {
          suppressed = true;
          render(view);
          return true;
        }
        return false;
      },
    },
    view(view) {
      void getFormat;
      return {
        update: (v) => render(v),
        destroy: () => {
          dom?.remove();
          dom = null;
        },
      };
    },
  });
}

function isExactCue(view: EditorView, state: ACState, item: string): boolean {
  return state.kind === 'character' && view.state.doc.textBetween(state.from, state.to).toUpperCase() === item.toUpperCase();
}

/** Candidate characters/locations from the document itself. */
export function docCharacters(doc: PMNode, excludeCuePos?: number): string[] {
  const counts = new Map<string, number>();
  doc.descendants((n, pos) => {
    if (pos !== excludeCuePos && n.type === schema.nodes.line && n.attrs.type === 'character') {
      const c = characterName(n.textContent);
      if (c) counts.set(c, (counts.get(c) || 0) + 1);
    }
    return n.type !== schema.nodes.line;
  });
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([c]) => c);
}
export function docLocations(doc: PMNode): string[] {
  const s = new Set<string>();
  doc.descendants((n) => {
    if (n.type === schema.nodes.line && n.attrs.type === 'scene') {
      const h = parseHeading(n.textContent);
      if (h.location) s.add(h.location);
    }
    return n.type !== schema.nodes.line;
  });
  return [...s];
}

// ---------------------------------------------------------------------------
// Find & replace

export interface FindState {
  query: string;
  caseSensitive: boolean;
  regex: boolean;
  wholeWord: boolean;
  matches: { from: number; to: number }[];
  current: number;
  deco: DecorationSet;
}
export const findKey = new PluginKey<FindState>('find');
const FIND_EMPTY: FindState = { query: '', caseSensitive: false, regex: false, wholeWord: false, matches: [], current: 0, deco: DecorationSet.empty };

export function computeMatches(doc: PMNode, q: string, cs: boolean, regex: boolean, ww: boolean): { from: number; to: number }[] {
  if (!q) return [];
  let re: RegExp;
  try {
    const src = regex ? q : q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    re = new RegExp(ww ? `\\b(?:${src})\\b` : src, cs ? 'g' : 'gi');
  } catch {
    return [];
  }
  const out: { from: number; to: number }[] = [];
  doc.descendants((n, pos) => {
    if (n.type !== schema.nodes.line) return true;
    const text = n.textContent;
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      if (!m[0].length) {
        re.lastIndex++;
        continue;
      }
      out.push({ from: pos + 1 + m.index, to: pos + 1 + m.index + m[0].length });
      if (out.length > 5000) return false;
    }
    return false;
  });
  return out;
}

function findDeco(doc: PMNode, st: FindState): DecorationSet {
  return DecorationSet.create(
    doc,
    st.matches.map((m, i) => Decoration.inline(m.from, m.to, { class: i === st.current ? 'find-match current' : 'find-match' })),
  );
}

export function findPlugin() {
  return new Plugin<FindState>({
    key: findKey,
    state: {
      init: () => FIND_EMPTY,
      apply(tr, prev) {
        const m = tr.getMeta(findKey) as Partial<FindState> | undefined;
        if (m) {
          const next = { ...prev, ...m };
          next.matches = computeMatches(tr.doc, next.query, next.caseSensitive, next.regex, next.wholeWord);
          next.current = Math.min(next.current, Math.max(0, next.matches.length - 1));
          next.deco = findDeco(tr.doc, next);
          return next;
        }
        if (tr.docChanged && prev.query) {
          const next = { ...prev, matches: computeMatches(tr.doc, prev.query, prev.caseSensitive, prev.regex, prev.wholeWord) };
          next.current = Math.min(next.current, Math.max(0, next.matches.length - 1));
          next.deco = findDeco(tr.doc, next);
          return next;
        }
        return prev;
      },
    },
    props: { decorations: (s) => findKey.getState(s)?.deco },
  });
}

// ---------------------------------------------------------------------------
// Typewriter scrolling: keep the caret line vertically centred

export function typewriterPlugin(enabled: () => boolean, smooth: () => boolean) {
  return new Plugin({
    view() {
      return {
        update(view, prev) {
          if (!enabled() || (view.state.selection.eq(prev.selection) && view.state.doc === prev.doc) || !view.hasFocus()) return;
          const scroller = view.dom.closest('.editor-scroll') as HTMLElement | null;
          if (!scroller) return;
          requestAnimationFrame(() => {
            try {
              const c = view.coordsAtPos(view.state.selection.head);
              const r = scroller.getBoundingClientRect();
              const delta = c.top - (r.top + r.height / 2);
              if (Math.abs(delta) > 4) scroller.scrollBy({ top: delta, behavior: smooth() ? 'smooth' : 'auto' });
            } catch {
              /* ignore */
            }
          });
        },
      };
    },
  });
}
