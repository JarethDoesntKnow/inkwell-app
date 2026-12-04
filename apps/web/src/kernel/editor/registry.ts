import type { EditorView } from 'prosemirror-view';
import { selectLineById } from './lines.js';

const views = new Map<string, Set<EditorView>>();

export function registerView(docId: string, v: EditorView) {
  const s = views.get(docId) || new Set();
  s.add(v);
  views.set(docId, s);
  return () => s.delete(v);
}

export function viewsFor(docId: string): EditorView[] {
  return [...(views.get(docId) || [])];
}

let lastFocused: EditorView | null = null;
export function setLastFocused(v: EditorView | null) {
  lastFocused = v;
}

/** Scroll an open editor of `docId` to a line and place the caret there. */
export function focusLine(docId: string, lineId: string): boolean {
  const vs = viewsFor(docId);
  const v = vs.includes(lastFocused as EditorView) ? lastFocused! : vs[0];
  if (!v) return false;
  const tr = selectLineById(v.state, lineId);
  if (!tr) return false;
  v.dispatch(tr);
  v.focus();
  requestAnimationFrame(() => {
    const { node } = v.domAtPos(v.state.selection.from);
    const el = (node.nodeType === 1 ? node : node.parentElement) as HTMLElement | null;
    el?.closest('.el')?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    el?.closest('.el')?.classList.add('flash');
    setTimeout(() => el?.closest('.el')?.classList.remove('flash'), 900);
  });
  return true;
}
