import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { strToU8 } from 'fflate';
import { config } from '../../config.js';
import { jsonText } from '../../safeJson.js';
import type { BackupContribution, DuplicateContribution, ServerServices } from '../../core/modules/api.js';

export const mediaRoot = join(config.dataDir, 'production-media');
export const assetIdValid = (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id);
export type Asset = {
  id: string; mime: string; bytes: number; width: number; height: number;
  storage_key: string; thumbnail_key: string; sha256: string; thumb_bytes: number; filename: string | null;
};

export function imagePaths(id: string) {
  if (!assetIdValid(id)) throw new Error('Invalid production asset identifier.');
  return [id + '.webp', id + '-thumb.webp'] as const;
}

function rows(db: ServerServices['db'], id: string) {
  return db.prepare('SELECT * FROM production_media WHERE project_id = ? ORDER BY id').all(id) as Asset[];
}

export function removeFiles(id: string) {
  for (const name of imagePaths(id)) {
    for (const suffix of ['', '.tmp']) rmSync(join(mediaRoot, name + suffix), { force: true });
  }
}

export function storeFiles(id: string, contents: readonly [Buffer, Buffer]) {
  mkdirSync(mediaRoot, { recursive: true, mode: 0o700 });
  const files = imagePaths(id).map((name, i) => ({ path: join(mediaRoot, name), bytes: contents[i] }));
  try {
    for (const { path, bytes } of files) writeFileSync(path + '.tmp', bytes, { flag: 'wx', mode: 0o600, flush: true });
    for (const { path } of files) renameSync(path + '.tmp', path);
  } catch (error) {
    removeFiles(id);
    throw error;
  }
}

const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
export function auditedFiles(asset: Asset): [Buffer, Buffer] {
  const [full, thumb] = imagePaths(asset.id).map(path => readFileSync(join(mediaRoot, path)));
  if (full.byteLength !== asset.bytes || thumb.byteLength !== asset.thumb_bytes || hash(full) !== asset.sha256) {
    throw new Error('Production image failed verification: ' + asset.id);
  }
  return [full, thumb];
}

/** A missing file leaves its attachment ID available for recovery. */
export function availableFiles(asset: Asset) {
  try { return auditedFiles(asset); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export function duplicateMedia(db: ServerServices['db']): DuplicateContribution {
  return {
    id: 'production-media.duplicate',
    allocate(ctx) {
      if (!ctx.projects) return;
      for (const asset of rows(db, ctx.projects.source)) {
        ctx.ids.allocate('production-media.asset', asset.id, imagePaths(asset.id).every(path => existsSync(join(mediaRoot, path))) ? undefined : asset.id);
      }
    },
    copy(ctx) {
      if (!ctx.projects) return;
      const { source, target } = ctx.projects;
      for (const asset of rows(db, source)) {
        const id = ctx.ids.require('production-media.asset', asset.id);
        const contents = availableFiles(asset);
        if (!contents) continue;
        const [storage, thumbnail] = imagePaths(id);
        ctx.rollback?.(() => removeFiles(id));
        storeFiles(id, contents);
        db.prepare('INSERT INTO production_media VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)').run(
          id, target, asset.mime, asset.bytes, asset.width, asset.height, asset.sha256, storage, thumbnail, Date.now(), asset.thumb_bytes, asset.filename,
        );
      }
    },
  };
}

export function backupMedia(db: ServerServices['db']): BackupContribution {
  return {
    id: 'production-media.backup', version: 1,
    fields: () => ({}),
    *collect({ docId, projectId }) {
      if (docId || !projectId) return;
      const manifest = [];
      for (const asset of rows(db, projectId)) {
        const contents = availableFiles(asset);
        if (!contents) {
          manifest.push({ assetId: asset.id, unavailable: 'Restore this image from a backup with its original bytes.' });
          continue;
        }
        const [full, thumb] = contents;
        const [name, thumbName] = imagePaths(asset.id);
        const path = 'media/' + name;
        yield { path, data: new Uint8Array(full) };
        yield { path: 'media/' + thumbName, data: new Uint8Array(thumb) };
        manifest.push({
          assetId: asset.id, path, thumbnail: 'media/' + thumbName, sha256: asset.sha256,
          mime: asset.mime, bytes: asset.bytes, width: asset.width, height: asset.height,
        });
      }
      yield { path: 'media/manifest.json', data: strToU8(jsonText(manifest, 2)) };
    },
  };
}
