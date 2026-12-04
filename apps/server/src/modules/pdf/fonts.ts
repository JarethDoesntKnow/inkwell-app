import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type { FontSet } from '@inkwell/shared/modules/pdf';

const require = createRequire(import.meta.url);
let fonts: FontSet | null = null;
export function loadFonts(): FontSet {
  if (fonts) return fonts;
  const dir = process.env.FONTS_DIR || join(dirname(require.resolve('@inkwell/shared/package.json')), 'fonts');
  const r = (f: string) => new Uint8Array(readFileSync(join(dir, f)));
  fonts = { regular: r('CourierPrime-Regular.ttf'), bold: r('CourierPrime-Bold.ttf'), italic: r('CourierPrime-Italic.ttf'), boldItalic: r('CourierPrime-BoldItalic.ttf') };
  return fonts;
}
