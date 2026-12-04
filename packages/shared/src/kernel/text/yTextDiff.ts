import type { Text } from 'yjs';

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

/**
 * Turn `text` into `next` with the smallest single change (one cut and one
 * insert), so edits made by others elsewhere in the text are kept. Never
 * splits a surrogate pair.
 */
export function applyTextDiff(text: Text, next: string) {
  const prev = text.toString();
  if (prev === next) return;
  let p = 0;
  const max = Math.min(prev.length, next.length);
  while (p < max && prev.charCodeAt(p) === next.charCodeAt(p)) p++;
  if (p > 0 && isHigh(prev.charCodeAt(p - 1))) p--;
  let e = 0;
  while (e < max - p && prev.charCodeAt(prev.length - 1 - e) === next.charCodeAt(next.length - 1 - e)) e++;
  if (e > 0 && isLow(prev.charCodeAt(prev.length - e))) e--;
  const del = prev.length - p - e;
  const ins = next.slice(p, next.length - e);
  text.doc!.transact(() => {
    if (del > 0) text.delete(p, del);
    if (ins) text.insert(p, ins);
  });
}
