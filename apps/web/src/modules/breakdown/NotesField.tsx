import { useEffect, useRef } from 'react';
import * as Y from 'yjs';
import { MAX_NOTE } from '@inkwell/shared/modules/breakdown';

/** The one change (cut and insert) that turns `prev` into `next`, never splitting a surrogate pair. */
function change(prev: string, next: string): { at: number; del: number; ins: string } {
  let p = 0;
  const max = Math.min(prev.length, next.length);
  while (p < max && prev.charCodeAt(p) === next.charCodeAt(p)) p++;
  if (p > 0 && prev.charCodeAt(p - 1) >= 0xd800 && prev.charCodeAt(p - 1) <= 0xdbff) p--;
  let e = 0;
  while (e < max - p && prev.charCodeAt(prev.length - 1 - e) === next.charCodeAt(next.length - 1 - e)) e++;
  if (e > 0 && prev.charCodeAt(prev.length - e) >= 0xdc00 && prev.charCodeAt(prev.length - e) <= 0xdfff) e--;
  return { at: p, del: prev.length - p - e, ins: next.slice(p, next.length - e) };
}

/**
 * A textarea bound to a shared Y.Text.
 *
 * The box always shows exactly the shared text: other people's edits are put
 * into it the moment they arrive, with your cursor moved along with the words
 * around it. Each edit you make is worked out against what the box showed just
 * before it (never against a newer shared text), so it can't undo or swallow
 * what someone else just typed.
 */
export function NotesField({ text, write, fallback = '', readOnly, label, placeholder }: { text: Y.Text; write: (next: string) => void; fallback?: string; readOnly: boolean; label: string; placeholder: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  // this box's own writes: other boxes on the same notes (a split pane) must still hear them
  const origin = useRef(Symbol('notes-field')).current;
  // what the box showed after the last sync: the base every local edit is measured from
  const shown = useRef(text.toString() || fallback);
  const undo = useRef<Y.UndoManager | null>(null);
  useEffect(() => {
    const manager = new Y.UndoManager(text, { trackedOrigins: new Set([origin]) });
    undo.current = manager;
    const el = ref.current;
    if (!el) return;
    shown.current = text.toString() || fallback;
    el.value = shown.current;
    const onChange = (e: Y.YTextEvent, tr: Y.Transaction) => {
      if (tr.origin === origin) return;
      manager.stopCapturing();
      const direction = el.selectionDirection;
      let start = el.selectionStart ?? 0;
      let end = el.selectionEnd ?? 0;
      // move the cursor with the words: by what was inserted or removed before it
      let pos = 0;
      for (const d of e.delta) {
        if (d.retain) pos += d.retain;
        else if (typeof d.insert === 'string') {
          const n = d.insert.length;
          if (pos < start || (pos === start && start !== end)) start += n;
          if (pos < end) end += n;
          pos += n;
        } else if (d.delete) {
          const n = d.delete;
          if (pos < start) start -= Math.min(n, start - pos);
          if (pos < end) end -= Math.min(n, end - pos);
        }
      }
      shown.current = text.toString();
      el.value = shown.current;
      el.setSelectionRange(start, end, direction);
    };
    text.observe(onChange);
    return () => { text.unobserve(onChange); manager.destroy(); undo.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);
  return (
    <textarea
      ref={ref}
      rows={3}
      aria-label={label}
      maxLength={MAX_NOTE}
      defaultValue={shown.current}
      readOnly={readOnly}
      placeholder={placeholder}
      onKeyDown={(e) => {
        if (readOnly || !(e.ctrlKey || e.metaKey) || e.altKey) return;
        const key = e.key.toLowerCase();
        if (key !== 'z' && key !== 'y') return;
        e.preventDefault();
        e.stopPropagation();
        if (key === 'y' || e.shiftKey) undo.current?.redo();
        else undo.current?.undo();
      }}
      onInput={(e) => {
        const el = e.currentTarget;
        if (readOnly) {
          el.value = shown.current;
          return;
        }
        const next = el.value;
        const prev = shown.current;
        shown.current = next;
        text.doc!.transact(() => {
          // notes stored the older way move into the shared text first (see setSceneNotes)
          if (!text.length && prev && prev === fallback) write(prev);
          const { at, del, ins } = change(prev, next);
          if (del) text.delete(at, del);
          if (ins) text.insert(at, ins);
          write(text.toString());
        }, origin);
      }}
    />
  );
}
