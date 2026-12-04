import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { HTTPException } from 'hono/http-exception';
import { CARRIED_ASSETS_ALIAS, type ScriptDoc } from '@inkwell/shared/kernel';
import { importFile, writeJson } from '@inkwell/shared/modules/transfer';

export const packageExtension = '.inkwell-production.zip';
export const packageLimit = 160 * 1024 * 1024;
const fileNames = /^(?:manifest\.json|script\.json|media\/[0-9a-f-]{36}\.webp)$/;
type Asset = { id: string; mime: string; size: number; width: number; height: number; sha256: string; data?: string; path?: string };
type Bundles = Record<string, { version: number; assets: Asset[]; missing?: { id: string; recovery: string }[] }>;

export function writeProductionPackage(script: ScriptDoc) {
  const { [CARRIED_ASSETS_ALIAS.metaKey]: raw, ...meta } = script.meta;
  const bundles = (raw ?? {}) as Bundles;
  const files: Record<string, Uint8Array> = { 'script.json': strToU8(writeJson({ ...script, meta: meta as ScriptDoc['meta'] })) };
  const stores: Bundles = {};
  for (const [id, bundle] of Object.entries(bundles)) {
    stores[id] = { ...bundle, assets: bundle.assets.map(({ id, data, ...fields }) => {
      const path = 'media/' + id + '.webp';
      if (!data || !fileNames.test(path) || Object.hasOwn(files, path)) throw new Error('Invalid production archive path.');
      files[path] = new Uint8Array(Buffer.from(data, 'base64'));
      return { id, ...fields, path };
    }) };
  }
  files['manifest.json'] = strToU8(JSON.stringify({ version: 1, stores }));
  if (Object.values(files).reduce((total, entry) => total + entry.length, 0) > packageLimit) {
    throw new HTTPException(413, { message: 'This production package exceeds the server package limit.' });
  }
  // Stored images are already compressed. Keeping entries stored also makes the package safe under the import ratio limit.
  return zipSync(files, { level: 0 });
}

function validateDirectory(data: Uint8Array) {
  const invalid = () => new Error('Invalid or oversized production archive.');
  if (data.byteLength < 22 || data.byteLength > packageLimit) throw invalid();
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const u16 = (offset: number) => view.getUint16(offset, true);
  const u32 = (offset: number) => view.getUint32(offset, true);
  let end = data.length - 22;
  const lower = Math.max(0, end - 65535);
  while (end >= lower && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== data.length)) end--;
  if (end < lower || u16(end + 4) || u16(end + 6)) throw invalid();
  const length = u16(end + 10), centralSize = u32(end + 12);
  let offset = u32(end + 16), total = 0;
  if (length > 20_000 || length !== u16(end + 8) || offset + centralSize !== end) throw invalid();
  const names = new Set<string>();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for (let i = 0; i < length; i++) {
    if (offset + 46 > end || u32(offset) !== 0x02014b50) throw invalid();
    const flags = u16(offset + 8), method = u16(offset + 10);
    const compressed = u32(offset + 20), size = u32(offset + 24);
    const nameSize = u16(offset + 28), extra = u16(offset + 30), comment = u16(offset + 32);
    const attributes = u32(offset + 38), local = u32(offset + 42);
    const localEnd = u32(end + 16);
    const name = decoder.decode(data.subarray(offset + 46, offset + 46 + nameSize));
    if ((flags & 1) || (method !== 0 && method !== 8) || (attributes >>> 16 & 0xf000) === 0xa000 ||
        !fileNames.test(name) || names.has(name) || offset + 46 + nameSize + extra + comment > end ||
        local + 30 > localEnd || u32(local) !== 0x04034b50 || u16(local + 8) !== method ||
        u16(local + 26) !== nameSize || local + 30 + nameSize + u16(local + 28) + compressed > localEnd ||
        decoder.decode(data.subarray(local + 30, local + 30 + nameSize)) !== name ||
        (method === 0 && compressed !== size) || size > Math.max(compressed, 1) * 100) throw invalid();
    names.add(name);
    total += size;
    if (total > packageLimit) throw invalid();
    offset += 46 + nameSize + extra + comment;
  }
  if (offset !== end || !names.has('manifest.json') || !names.has('script.json')) throw invalid();
  return names;
}

export function readProductionPackage(data: Uint8Array) {
  const names = validateDirectory(data);
  const entries = unzipSync(data);
  const manifest = JSON.parse(strFromU8(entries['manifest.json'])) as { version: number; stores?: Bundles };
  if (!manifest || manifest.version !== 1 || !manifest.stores || typeof manifest.stores !== 'object' || Array.isArray(manifest.stores)) {
    throw new Error('Unsupported production archive version.');
  }
  const used = new Set(['manifest.json', 'script.json']);
  const stores: Bundles = Object.create(null);
  for (const [id, bundle] of Object.entries(manifest.stores)) {
    if (!/^[a-z][a-z0-9_.:-]{1,100}$/.test(id) || !bundle || ![1, 2].includes(bundle.version) || !Array.isArray(bundle.assets) ||
        (bundle.version === 1 ? bundle.missing !== undefined : !Array.isArray(bundle.missing))) throw new Error('Invalid production manifest.');
    stores[id] = { ...bundle, assets: bundle.assets.map(entry => {
      const { path, ...fields } = entry;
      if (typeof path !== 'string' || path !== 'media/' + entry.id + '.webp' || used.has(path) || !names.has(path) ||
          !entries[path] || entries[path].length !== fields.size) throw new Error('Missing or invalid media entry.');
      used.add(path);
      return { ...fields, data: Buffer.from(entries[path]).toString('base64') };
    }) };
  }
  if (used.size !== names.size) throw new Error('The production archive contains unreferenced files.');
  const script = importFile('script.json', entries['script.json']);
  script.meta[CARRIED_ASSETS_ALIAS.metaKey] = stores;
  return script;
}
