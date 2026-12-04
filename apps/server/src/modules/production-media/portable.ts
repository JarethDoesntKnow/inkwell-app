import { createHash, randomUUID } from 'node:crypto';
import { HTTPException } from 'hono/http-exception';
import sharp from 'sharp';
import type { PortableAssetStore, ServerServices } from '../../core/modules/api.js';
import { assetIdValid, auditedFiles, availableFiles, imagePaths, removeFiles, storeFiles, type Asset } from './files.js';

const limit = 100 * 1024 * 1024;
export const mediaQuota = (() => {
  const value = Number(process.env.PRODUCTION_MEDIA_QUOTA_BYTES);
  return Number.isSafeInteger(value) && value > 0 ? value : 2 * 1024 ** 3;
})();
const sum = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
type Entry = { id: string; mime: 'image/webp'; size: number; width: number; height: number; sha256: string; data: string; filename?: string };

export function portableMedia(db: ServerServices['db']): PortableAssetStore {
  const read = (project: string, id: string) => db.prepare('SELECT * FROM production_media WHERE project_id = ? AND id = ?').get(project, id) as Asset | undefined;
  return {
    id: 'production-media.assets',
    collect(project, ids) {
      const result: Entry[] = [];
      const missing: { id: string; recovery: string }[] = [];
      let bytes = 0;
      for (const id of ids) {
        const asset = read(project, id);
        const contents = asset ? availableFiles(asset) : null;
        if (!asset || !contents) {
          missing.push({ id, recovery: 'Restore this image from a backup with its original bytes.' });
          continue;
        }
        bytes += asset.bytes;
        if (bytes > limit) throw new HTTPException(413, { message: 'This file exceeds the 100 MiB embedded media limit.' });
        const [full] = contents;
        result.push({ id, mime: 'image/webp', size: asset.bytes, width: asset.width, height: asset.height, sha256: asset.sha256, data: full.toString('base64'), ...(asset.filename ? { filename: asset.filename } : {}) });
      }
      return missing.length ? { version: 2, assets: result, missing } : { version: 1, assets: result };
    },
    async prepare(project, ids, raw) {
      const fail = () => new HTTPException(422, { message: 'The exported image manifest is incomplete or invalid.' });
      const staged: { id: string; entry: Entry; full: Buffer; thumb: Buffer }[] = [];
      const mapping = new Map<string, string>();
      if (raw === undefined) {
        // Existing snapshots from this project can still refer to its immutable assets.
        for (const id of ids) {
          const asset = read(project, id);
          try { if (!asset) throw fail(); auditedFiles(asset); } catch { throw fail(); }
          mapping.set(id, id);
        }
      } else {
        const bundle = raw as { version?: unknown; assets?: unknown; missing?: unknown } | null;
        if (!bundle || !Array.isArray(bundle.assets) || ids.size > 10_000) throw fail();
        const missing = bundle.version === 1 && bundle.missing === undefined ? []
          : bundle.version === 2 && Array.isArray(bundle.missing) ? bundle.missing : null;
        if (!missing || bundle.assets.length + missing.length !== ids.size) throw fail();
        for (const placeholder of missing) {
          const id = placeholder?.id;
          if (typeof id !== 'string' || !assetIdValid(id) || !ids.has(id) || mapping.has(id)) throw fail();
          mapping.set(id, id);
        }
        let bytes = 0;
        for (const entry of bundle.assets as Entry[]) {
          if (!entry || typeof entry.id !== 'string' || !assetIdValid(entry.id) || !ids.has(entry.id) || mapping.has(entry.id) ||
              (entry.filename !== undefined && (typeof entry.filename !== 'string' || entry.filename.length > 255)) ||
              entry.mime !== 'image/webp' || !Number.isSafeInteger(entry.size) || entry.size < 1 || typeof entry.data !== 'string' ||
              entry.data.length !== 4 * Math.ceil(entry.size / 3) || typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(entry.sha256)) throw fail();
          bytes += entry.size;
          if (bytes > limit) throw new HTTPException(413, { message: 'This file exceeds the 100 MiB embedded media limit.' });
          const full = Buffer.from(entry.data, 'base64');
          if (full.length !== entry.size || sum(full) !== entry.sha256) throw fail();
          const pipeline = sharp(full, { limitInputPixels: 32_000_000, failOn: 'warning' }).timeout({ seconds: 8 });
          let thumb: Buffer;
          try {
            const metadata = await pipeline.metadata();
            if (metadata.format !== 'webp' || !metadata.width || !metadata.height || metadata.width !== entry.width || metadata.height !== entry.height ||
                metadata.width > 8192 || metadata.height > 8192 || (metadata.pages ?? 1) > 1 ||
                metadata.exif || metadata.icc || metadata.iptc || metadata.xmp) throw fail();
            thumb = await pipeline.resize(480, 480, { fit: 'inside', withoutEnlargement: true }).webp().toBuffer();
          } catch { throw fail(); }
          const existing = read(project, entry.id);
          if (existing?.sha256 === entry.sha256) {
            try { auditedFiles(existing); mapping.set(entry.id, entry.id); continue; }
            catch { /* The package can restore bytes under a fresh immutable ID. */ }
          }
          const id = randomUUID();
          mapping.set(entry.id, id);
          staged.push({ id, entry, full, thumb });
        }
      }
      const written: string[] = [];
      return {
        ids: mapping,
        store() {
          if (!staged.length) return;
          const usage = db.prepare('SELECT count(*) AS count, coalesce(sum(bytes + thumb_bytes), 0) AS total FROM production_media WHERE project_id = ?')
            .get(project) as { count: number; total: number };
          if (usage.count + staged.length > 10_000 ||
              usage.total + staged.reduce((bytes, asset) => bytes + asset.full.length + asset.thumb.length, 0) > mediaQuota) {
            throw new HTTPException(409, { message: 'This project has reached its image storage limit.' });
          }
          for (const { id, entry, full, thumb } of staged) {
            const [storage, thumbnail] = imagePaths(id);
            storeFiles(id, [full, thumb]);
            written.push(id);
            db.prepare('INSERT INTO production_media VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)').run(
              id, project, entry.mime, entry.size, entry.width, entry.height, entry.sha256, storage, thumbnail, Date.now(), thumb.length, entry.filename ?? null,
            );
          }
        },
        cleanup() { for (const id of written) removeFiles(id); },
      };
    },
  };
}
