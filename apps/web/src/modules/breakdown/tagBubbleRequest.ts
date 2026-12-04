import type { EditorView } from 'prosemirror-view';

const pending = new WeakMap<EditorView, HTMLElement>();
const event = 'inkwell:tag-bubble';

export function requestTagBubble(view: EditorView, opener: HTMLElement) {
  pending.set(view, opener);
  window.dispatchEvent(new Event(event));
}

export function hasPendingTagBubble(view: EditorView): boolean {
  return pending.has(view);
}

export function subscribeTagBubbleRequest(listener: () => void) {
  window.addEventListener(event, listener);
  return () => window.removeEventListener(event, listener);
}

export function watchTagBubbleRequest(view: EditorView, focus: (opener: HTMLElement) => void) {
  const onRequest = () => {
    const opener = pending.get(view);
    if (!opener) return;
    pending.delete(view);
    focus(opener);
  };
  const unsubscribe = subscribeTagBubbleRequest(onRequest);
  onRequest();
  return unsubscribe;
}
