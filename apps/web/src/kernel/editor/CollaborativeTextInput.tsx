import { productionLimits } from '@inkwell/shared/kernel';
import { useEffect, useRef } from 'react';
import type * as Y from 'yjs';
import { applyTextDiff } from '@inkwell/shared/kernel';
import { scopeTextHistory, stepTextHistory, textHistory } from './textHistory.js';

export function mapSelection(delta: Y.YTextEvent['delta'], start: number, end: number) {
  let position = 0;
  for (const op of delta) {
    if (op.retain) position += op.retain;
    else if (typeof op.insert === 'string') {
      if (position < start || (position === start && start !== end)) start += op.insert.length;
      if (position < end) end += op.insert.length;
      position += op.insert.length;
    } else if (op.delete) {
      start -= Math.max(0, Math.min(op.delete, start - position));
      end -= Math.max(0, Math.min(op.delete, end - position));
    }
  }
  return [start, end] as const;
}

export function CollaborativeTextInput({ text, label, max, editable, readOnly, rows = 3, placeholder, history }: {
  text: Y.Text; label: string; max: number; editable: () => boolean; readOnly?: boolean; rows?: number; placeholder?: string; history?: Y.UndoManager;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const origin = useRef(Symbol('collaborative text')).current;
  useEffect(() => {
    const el = input.current!;
    const manager = history ?? textHistory(text);
    if (history) scopeTextHistory(history, text);
    manager.addTrackedOrigin(origin);
    el.value = text.length <= productionLimits.hardStoredNote ? text.toString() : '';
    const sync = (event: Y.YTextEvent, transaction: Y.Transaction) => {
      if (transaction.origin === origin) return;
      const { selectionStart, selectionEnd, selectionDirection } = el;
      const [start, end] = mapSelection(event.delta, selectionStart, selectionEnd);
      el.value = text.length <= productionLimits.hardStoredNote ? text.toString() : '';
      el.setSelectionRange(start, end, selectionDirection);
    };
    text.observe(sync);
    return () => { text.unobserve(sync); manager.removeTrackedOrigin(origin); };
  }, [history, origin, text]);
  const undo = (redo: boolean) => {
    if (!editable()) return;
    if (history) { stepTextHistory(history, text, redo); return; }
    const manager = textHistory(text);
    if (redo) manager.redo();
    else manager.undo();
  };
  return <textarea ref={input} readOnly={readOnly} aria-label={label} rows={rows} placeholder={placeholder}
    maxLength={text.length > max ? undefined : max}
    onKeyDown={event => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key !== 'z' && key !== 'y') return;
      event.preventDefault();
      event.stopPropagation();
      undo(key === 'y' || event.shiftKey);
    }}
    onInput={event => {
      const next = event.currentTarget.value;
      if (text.length > productionLimits.hardStoredNote) { event.currentTarget.value = ''; return; }
      if (!editable() || (next.length > max && next.length >= text.length)) {
        event.currentTarget.value = text.toString();
        return;
      }
      text.doc!.transact(() => applyTextDiff(text, next), origin);
    }} />;
}
