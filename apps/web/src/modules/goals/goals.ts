import type { Node as PMNode } from 'prosemirror-model';

const WORD = /[\p{L}\p{N}'’-]+/gu;
let pending = 0;
let pendingPages = 0;
const lastCount = new Map<string, number>();
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<(words: number) => void>();
let sessionWords = 0;

function count(doc: PMNode) {
  let n = 0;
  doc.descendants((x) => {
    if (x.isText) n += (x.text!.match(WORD) || []).length;
    return true;
  });
  return n;
}

/** Credit words the local user adds (remote edits only move the baseline). */
export function trackWords(docId: string, before: PMNode, after: PMNode, local: boolean) {
  const prev = lastCount.get(docId) ?? count(before);
  const cur = count(after);
  lastCount.set(docId, cur);
  if (!local) return;
  const d = cur - prev;
  if (d > 0 && d < 400) {
    pending += d;
    sessionWords += d;
    pendingPages += d / 180;
    for (const l of listeners) l(sessionWords);
    schedule();
  }
}

function schedule() {
  if (timer) return;
  timer = setTimeout(flush, 20000);
}

export function flush() {
  timer = null;
  if (!pending) return;
  const body = JSON.stringify({ words: pending, pages: Math.round(pendingPages * 100) / 100, day: new Date().toISOString().slice(0, 10) });
  pending = 0;
  pendingPages = 0;
  try {
    if (document.visibilityState === 'hidden' && navigator.sendBeacon) navigator.sendBeacon('/api/progress', new Blob([body], { type: 'application/json' }));
    else void fetch('/api/progress', { method: 'POST', headers: { 'content-type': 'application/json' }, body, keepalive: true }).catch(() => undefined);
  } catch {
    /* offline: lost increments are acceptable */
  }
}

export function onSessionWords(l: (w: number) => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

if (typeof window !== 'undefined') {
  window.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && flush());
}
