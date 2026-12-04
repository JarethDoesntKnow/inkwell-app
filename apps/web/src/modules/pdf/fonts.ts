import type { FontSet } from '@inkwell/shared/modules/pdf';

let fontCache: Promise<FontSet> | null = null;
export function loadFonts() {
  if (!fontCache) {
    const get = (f: string) => fetch(`/fonts/${f}`).then((r) => r.arrayBuffer()).then((b) => new Uint8Array(b));
    fontCache = Promise.all([get('CourierPrime-Regular.ttf'), get('CourierPrime-Bold.ttf'), get('CourierPrime-Italic.ttf'), get('CourierPrime-BoldItalic.ttf')]).then(([regular, bold, italic, boldItalic]) => ({ regular, bold, italic, boldItalic }));
    fontCache.catch(() => (fontCache = null));
  }
  return fontCache;
}
