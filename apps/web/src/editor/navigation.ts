import { TextSelection } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { useStore } from '../lib/store.js';
import { viewsFor } from '../kernel/editor/registry.js';
import { linePosById } from '../kernel/editor/lines.js';
import { beginLazyLoading } from '../kernel/ui/lazyLoading.js';

/** Open the actual script and wait for its editor instead of guessing a mount delay. */
export async function revealLine(docId: string, lineId: string, range?: { start: number; end: number }): Promise<EditorView | null> {
  const state = useStore.getState();
  if (state.filters[docId]) {
    const filters = { ...state.filters };
    delete filters[docId];
    useStore.setState({ filters });
  }
  let view = viewsFor(docId).find((v) => v.dom.isConnected && v.dom.getClientRects().length > 0);
  let release: (() => void) | null = null;
  const unlock = () => {
    const done = release;
    release = null;
    done?.();
  };
  if (!view) {
    release = beginLazyLoading();
    state.openTab({ kind: 'script', docId });
  }
  try {
    const until = Date.now() + 5000;
    while (Date.now() < until) {
      view = viewsFor(docId).find((v) => v.dom.isConnected && v.dom.getClientRects().length > 0);
      if (view) {
        let pos = linePosById(view.state.doc, lineId);
        if (pos < 0)
          view.state.doc.descendants((node, p) => {
            if (node.attrs.id === lineId && pos < 0) {
              pos = p;
              return false;
            }
            return pos < 0;
          });
        if (pos >= 0) {
          const node = view.state.doc.nodeAt(pos)!;
          let tr = view.state.tr;
          if (node.type.name === 'line') {
            const from = visibleOffset(node, range?.start ?? 0);
            const to = visibleOffset(node, range?.end ?? range?.start ?? 0);
            tr = tr.setSelection(TextSelection.create(tr.doc, pos + 1 + from, pos + 1 + to));
          } else tr = tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(tr.doc.content.size, pos + 1))));
          view.dispatch(tr.scrollIntoView());
          unlock();
          view.focus();
          await new Promise(requestAnimationFrame);
          const dom = view.nodeDOM(pos) || view.domAtPos(view.state.selection.from).node;
          const element = (dom.nodeType === 1 ? (dom as Element) : dom.parentElement)?.closest('.el');
          const scroller = view.dom.closest('.editor-scroll');
          if (element && scroller) {
            const r = element.getBoundingClientRect(),
              s = scroller.getBoundingClientRect();
            scroller.scrollTop += r.top - s.top - Math.max(16, (s.height - r.height) / 2);
            element.animate?.([{ backgroundColor: 'var(--accent-soft)' }, { backgroundColor: 'transparent' }], { duration: 900 });
            element.classList.add('flash');
            setTimeout(() => element.classList.remove('flash'), 900);
          }
          return view;
        }
        break;
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 30);
        requestAnimationFrame(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    unlock();
    useStore.getState().toast('This passage has changed or is no longer available. Check the current script.', 'info');
    return null;
  } finally {
    unlock();
  }
}

/** Map an offset in visible text past retained revision deletions. */
export function visibleOffset(node: import('prosemirror-model').Node, offset: number) {
  let visible = 0,
    result = node.content.size,
    found = false;
  node.forEach((child, pos) => {
    if (found || child.marks.some((m) => m.type.name === 'del')) return;
    if (visible + child.nodeSize >= offset) {
      result = pos + Math.max(0, offset - visible);
      found = true;
    }
    visible += child.nodeSize;
  });
  return result;
}
