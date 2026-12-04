import type { BackupReadContext, IdRemapper, DuplicateContext } from './dataContracts.js';
import * as Y from 'yjs';
import { serverModules } from './current.js';

export function createIdRemapper(): IdRemapper {
  const namespaces = new Map<string, Map<string, string>>();
  return {
    allocate(namespace, oldId, replacement) {
      let ids = namespaces.get(namespace);
      if (!ids) { ids = new Map(); namespaces.set(namespace, ids); }
      if (!ids.has(oldId)) ids.set(oldId, replacement ?? crypto.randomUUID());
      return ids.get(oldId)!;
    },
    require(namespace, oldId) {
      const value = namespaces.get(namespace)?.get(oldId);
      if (!value) throw new Error(`Missing duplicate mapping: ${namespace}/${oldId}`);
      return value;
    },
  };
}
export function duplicateData(target: Y.Doc, docIds: ReadonlyMap<string, string>, registry = serverModules()?.duplicates, options: Pick<DuplicateContext, 'projects' | 'scripts' | 'rollback'> = {}) {
  const source = new Y.Doc();
  Y.applyUpdate(source, Y.encodeStateAsUpdate(target));
  const ids = createIdRemapper();
  const ctx = { source, target, docIds, ids, remapOrphanDocument: (id: string) => ids.allocate('orphan-document', id), ...options };
  const entries = registry?.list() ?? [];
  try {
    for (const entry of entries) entry.allocate(ctx);
    for (const entry of entries) entry.copy(ctx);
    const opaque = target.getMap('extensions');
    for (const [oldId, newId] of docIds) if (opaque.has(oldId)) {
      opaque.set(newId, opaque.get(oldId)); opaque.delete(oldId);
    }
    const srcLines = source.getMap<string>('importedLineIds');
    const dstLines = target.getMap<string>('importedLineIds');
    for (const [entry, lineId] of srcLines) {
      try {
        const parsed: unknown = JSON.parse(entry);
        if (Array.isArray(parsed) && parsed.length === 2 && typeof parsed[0] === 'string' && typeof parsed[1] === 'string') {
          const newDocId = docIds.get(parsed[0]);
          if (newDocId && typeof lineId === 'string') {
            dstLines.set(JSON.stringify([newDocId, parsed[1]]), lineId);
            dstLines.delete(entry);
          }
        }
      } catch {
        // Ignore malformed entries.
      }
    }
  } finally { source.destroy(); }
}
export function backupFields(ctx: BackupReadContext, registry = serverModules()?.backups) {
  const fields: Record<string, unknown> = {};
  for (const entry of registry?.list() ?? []) {
    for (const [key, value] of Object.entries(entry.fields(ctx))) {
      if (key in fields) throw new Error(`Duplicate backup field: ${key}`);
      fields[key] = value;
    }
  }
  return fields;
}
export function backupFiles(
  ctx: BackupReadContext,
  registry = serverModules()?.backups,
  onError?: (entryId: string, error: unknown) => void,
) {
  const files: Record<string, Uint8Array> = {};
  let bytes = 0;
  for (const entry of registry?.list() ?? []) {
    try {
      for (const file of entry.collect(ctx)) {
        if (!file.path || file.path.startsWith('/') || file.path.includes('\\') || file.path.split('/').some(p => p === '..' || p === '.') || file.path in files) throw new Error(`Invalid backup path: ${file.path}`);
        bytes += file.data.byteLength;
        if (bytes > 64 * 1024 * 1024) throw new Error('Module backup exceeds size limit');
        files[file.path] = file.data;
      }
    } catch (error) {
      if (!onError) throw error;
      onError(entry.id, error);
    }
  }
  return files;
}

export function backupManifest() {
  return Object.fromEntries((serverModules()?.backups.list() ?? []).map(entry => [entry.id, { version: entry.version ?? 1 }]));
}
