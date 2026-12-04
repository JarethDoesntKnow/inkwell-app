import * as Y from 'yjs';

export function decodeRel(s: string): Y.RelativePosition | null {
  try {
    return Y.decodeRelativePosition(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
}
export function encodeRel(r: Y.RelativePosition): string {
  const u = Y.encodeRelativePosition(r);
  let s = '';
  u.forEach((b) => (s += String.fromCharCode(b)));
  return btoa(s);
}
