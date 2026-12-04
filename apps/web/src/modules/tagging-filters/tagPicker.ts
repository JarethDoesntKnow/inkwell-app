import { useStore } from '../../lib/store.js';

const event = 'inkwell:tag-picker';
let pending: { docId: string | null; name: string } | undefined;

export function openTagPicker() {
  const state = useStore.getState();
  const view = state.activeView;
  const selection = view?.state.selection;
  const text = view && selection && !selection.empty
    ? view.state.doc.textBetween(selection.from, selection.to, ' ').trim()
    : '';
  pending = { docId: state.activeDocId, name: text.length < 60 ? text : '' };
  state.set({ leftOpen: true, leftTab: 'tags' });
  window.dispatchEvent(new Event(event));
}

export function watchTagPicker(docId: string | null, focus: (name: string) => void) {
  const onRequest = () => {
    const request = pending;
    if (!request || request.docId !== docId) return;
    pending = undefined;
    focus(request.name);
  };
  window.addEventListener(event, onRequest);
  onRequest();
  return () => window.removeEventListener(event, onRequest);
}
