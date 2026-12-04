import { generateManifests } from '../../scripts/generate-module-manifests.mjs';

generateManifests();
// Bundles the server (and the shared package) into dist/index.js.
// Native/heavy dependencies stay external and are resolved from node_modules.
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
const here = (p) => fileURLToPath(new URL(p, import.meta.url));
await build({
  entryPoints: [here('./src/index.ts')],
  outfile: here('./dist/index.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  sourcemap: true,
  external: ['better-sqlite3', 'sharp', 'pdfjs-dist', 'ws', 'dictionary-*', '@cantoo/pdf-lib', '@pdf-lib/fontkit'],
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});
console.log('server built: apps/server/dist/index.js');
