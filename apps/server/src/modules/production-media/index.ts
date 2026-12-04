import { writeUser } from '../../auth.js';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import sharp from 'sharp';
import { mediaQuota, portableMedia } from './portable.js';
import { assetIdValid, auditedFiles, backupMedia, duplicateMedia, imagePaths, mediaRoot, removeFiles, storeFiles, type Asset } from './files.js';
import { collectRetainedMedia, defaultMediaGracePeriodMs, gcUnreferencedMedia, registerMediaRetainer, type MediaRetainer } from './retention.js';
import type { Env, ServerModule, ServerServices, ShareService } from '../../core/modules/api.js';

const maxFile = 10 * 1024 * 1024;
const maxBody = maxFile + 64 * 1024;
const maxPixels = 32_000_000;
const unavailable = () => new HTTPException(404, { message: 'Image unavailable.' });

const dto = ({ id, mime, bytes, width, height }: Pick<Asset, 'id' | 'mime' | 'bytes' | 'width' | 'height'>) => ({ assetId: id, mime, bytes, width, height });

function rateLimit(limit: number) {
  const counts = new Map<string, number>();
  let minute = 0;
  let requests = 0;
  return (scope: string) => {
    const current = Math.floor(Date.now() / 60_000);
    if (current !== minute) { minute = current; requests = 0; counts.clear(); }
    const count = (counts.get(scope) ?? 0) + 1;
    if (++requests > limit * 100 || count > limit) throw new HTTPException(429, { message: 'Too many image requests. Try again in a minute.' });
    counts.set(scope, count);
  };
}

const uploadRate = rateLimit(60);
const publicRate = rateLimit(600);
let decoding = 0;

async function multipart(request: Request) {
  const contentType = request.headers.get('content-type') || '';
  if (!/^multipart\/form-data\s*;/i.test(contentType)) throw new HTTPException(400, { message: 'Send a multipart image upload.' });
  const tooLarge = () => new HTTPException(413, { message: 'Images must be 10 MiB or smaller.' });
  if (Number(request.headers.get('content-length')) > maxBody) throw tooLarge();
  const reader = request.body?.getReader();
  if (!reader) throw new HTTPException(400, { message: 'Send an image file.' });
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      length += chunk.value.byteLength;
      if (length > maxBody) {
        void reader.cancel().catch(() => {});
        throw tooLarge();
      }
      chunks.push(chunk.value);
    }
    return await new Response(Buffer.concat(chunks, length), { headers: { 'content-type': contentType } }).formData();
  } catch (error) {
    if (error instanceof HTTPException) throw error;
    throw new HTTPException(400, { message: 'Invalid multipart image upload.' });
  } finally {
    reader.releaseLock();
  }
}

async function raster(file: File) {
  if (!file.size) throw new HTTPException(400, { message: 'The image is empty.' });
  if (file.size > maxFile) throw new HTTPException(413, { message: 'Images must be 10 MiB or smaller.' });
  const bytes = Buffer.from(await file.arrayBuffer());
  const format = bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255])) ? 'jpeg'
    : bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? 'png'
    : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP' ? 'webp' : null;
  if (!format || file.type !== 'image/' + format) {
    throw new HTTPException(415, { message: 'Choose a JPEG, PNG, or nonanimated WebP with the matching file type.' });
  }
  try {
    const input = sharp(bytes, { limitInputPixels: maxPixels, failOn: 'warning' }).timeout({ seconds: 8 });
    const metadata = await input.metadata();
    if (metadata.format !== format || !metadata.width || !metadata.height ||
        metadata.width > 8192 || metadata.height > 8192 || (metadata.pages ?? 1) > 1) throw new Error('Invalid raster');
    // libpng can expose only the default frame of an APNG.
    if (format === 'png') {
      let offset = 8;
      while (offset + 12 <= bytes.length) {
        if (bytes.toString('ascii', offset + 4, offset + 8) === 'acTL') throw new Error('Animated PNG');
        offset += 12 + bytes.readUInt32BE(offset);
      }
    }
    const full = await input.rotate().webp({ quality: 90 }).toBuffer({ resolveWithObject: true });
    const thumb = await sharp(full.data, { limitInputPixels: maxPixels }).timeout({ seconds: 8 })
      .resize(480, 480, { fit: 'inside', withoutEnlargement: true }).webp().toBuffer();
    return { full: full.data, thumb, width: full.info.width, height: full.info.height };
  } catch {
    throw new HTTPException(422, { message: 'Could not decode this image. Choose a still image under 8192 pixels per edge and 32 megapixels.' });
  }
}

function image(db: ServerServices['db'], project: string, id: string, variant: string | undefined) {
  if (!assetIdValid(id) || (variant !== undefined && variant !== 'full' && variant !== 'thumb')) throw unavailable();
  const asset = db.prepare('SELECT * FROM production_media WHERE project_id = ? AND id = ?').get(project, id) as Asset | undefined;
  if (!asset) throw unavailable();
  let bytes: Buffer;
  try { bytes = readFileSync(join(mediaRoot, imagePaths(id)[variant === 'thumb' ? 1 : 0])); }
  catch { throw unavailable(); }
  return new Response(new Uint8Array(bytes), { headers: {
    'Content-Type': asset.mime, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox", 'Referrer-Policy': 'no-referrer',
    'X-Robots-Tag': 'noindex, nofollow',
  } });
}

function privateRoutes({ db, projectAccess }: ServerServices) {
  const routes = new Hono<Env>();
  routes.post('/projects/:projectId/production-media', async c => {
    const project = c.req.param('projectId'), user = c.get('user'), session = c.get('session');
    projectAccess(project, user, session, 'editor');
    uploadRate(project + '/' + user.id);
    const idem = c.req.header('Idempotency-Key') ?? null;
    if (idem !== null && !/^[\w-]{1,120}$/.test(idem)) throw new HTTPException(400, { message: 'Invalid upload identifier.' });
    if (decoding >= 4) throw new HTTPException(429, { message: 'Image uploads are busy. Try again shortly.' });
    decoding++;
    try {
      const form = await multipart(c.req.raw);
      const file = form.get('file'), docId = form.get('docId'), scope = form.get('scope');
      const projectUpload = scope === 'project' && docId === null;
      const scriptUpload = scope === null && typeof docId === 'string' && !!docId && docId.length <= 120;
      if (!(file instanceof File) || (!projectUpload && !scriptUpload) || [...form].length !== 2) {
        throw new HTTPException(400, { message: 'Send one image file and one script ID or project scope.' });
      }
      const check = () => {
        projectAccess(project, writeUser(c), session, 'editor');
        if (scriptUpload && !db.prepare("SELECT 1 FROM documents WHERE id = ? AND project_id = ? AND kind = 'script' AND deleted = 0").get(docId, project)) {
          throw new HTTPException(404, { message: 'Script unavailable.' });
        }
      };
      const retry = () => idem ? db.prepare('SELECT * FROM production_media WHERE project_id = ? AND uploaded_by = ? AND upload_key = ?')
        .get(project, user.id, idem) as Asset | undefined : undefined;
      check();
      const previous = retry();
      if (previous) return c.json(dto(previous), 201);
      const decoded = await raster(file);
      check();
      const concurrent = retry();
      if (concurrent) return c.json(dto(concurrent), 201);
      const digest = createHash('sha256').update(decoded.full).digest('hex');
      if (projectUpload) {
        const duplicate = db.prepare('SELECT * FROM production_media WHERE project_id = ? AND sha256 = ? LIMIT 1')
          .get(project, digest) as Asset | undefined;
        if (duplicate) {
          try {
            auditedFiles(duplicate);
            return c.json(dto(duplicate), 201);
          } catch { /* Damaged or missing files on disk are not reused. */ }
        }
      }
      const usage = db.prepare('SELECT count(*) AS assets, coalesce(sum(bytes + thumb_bytes), 0) AS total FROM production_media WHERE project_id = ?')
        .get(project) as { assets: number; total: number };
      if (usage.assets >= 10_000 || usage.total + decoded.full.length + decoded.thumb.length > mediaQuota) {
        throw new HTTPException(409, { message: 'This project has reached its image storage limit.' });
      }
      const id = randomUUID(), [storage_key, thumbnail_key] = imagePaths(id);
      const asset = { id, storage_key, thumbnail_key, mime: 'image/webp', bytes: decoded.full.length, width: decoded.width, height: decoded.height };
      try {
        storeFiles(id, [decoded.full, decoded.thumb]);
        db.prepare('INSERT INTO production_media VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
          id, project, user.id, asset.mime, asset.bytes, asset.width, asset.height,
          digest, storage_key, thumbnail_key, Date.now(), idem, decoded.thumb.length, file.name.slice(0, 255) || null);
      } catch (error) {
        removeFiles(id);
        throw error;
      }
      return c.json(dto(asset), 201);
    } finally {
      decoding--;
    }
  });
  routes.get('/projects/:projectId/production-media/:assetId/metadata', c => {
    const project = c.req.param('projectId'), id = c.req.param('assetId');
    projectAccess(project, c.get('user'), c.get('session'));
    const asset = assetIdValid(id) && db.prepare('SELECT filename FROM production_media WHERE project_id = ? AND id = ?')
      .get(project, id) as { filename: string | null } | undefined;
    if (!asset) throw unavailable();
    c.header('Cache-Control', 'no-store');
    return c.json(asset);
  });
  routes.get('/projects/:projectId/production-media/:assetId', c => {
    const project = c.req.param('projectId');
    projectAccess(project, c.get('user'), c.get('session'));
    return image(db, project, c.req.param('assetId'), c.req.query('variant'));
  });
  return routes;
}

function publicRoutes(shares: Pick<ShareService, 'mediaProject'>, db: ServerServices['db']) {
  const routes = new Hono();
  routes.get('/share/:token/media/:assetId', async c => {
    c.header('Cache-Control', 'no-store');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('X-Robots-Tag', 'noindex, nofollow');
    const id = c.req.param('assetId'), token = c.req.param('token'), variant = c.req.query('variant');
    publicRate(token);
    try {
      if (!assetIdValid(id) || (variant !== undefined && variant !== 'full' && variant !== 'thumb')) throw unavailable();
      const project = await shares.mediaProject(token, id, projectId =>
        !!db.prepare('SELECT 1 FROM production_media WHERE id = ? AND project_id = ?').get(id, projectId));
      return image(db, project, id, variant);
    } catch (error) {
      if (error instanceof HTTPException && error.status === 404) return c.json({ error: 'Image unavailable.' }, 404);
      throw error;
    }
  });
  return routes;
}

export const module: ServerModule = {
  id: 'production-media', requires: ['share'],
  register(api) {
    api.modules.add({ id: 'production-media', label: 'Production media' });
    api.portableAssets.add(portableMedia(api.services.db));
    api.duplicates.add(duplicateMedia(api.services.db));
    api.backups.add(backupMedia(api.services.db));
    api.migrations.add({
      id: 'production-media.assets', version: 1,
      up(db) {
        db.exec(`CREATE TABLE IF NOT EXISTS production_media (
          id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          uploaded_by TEXT REFERENCES users(id) ON DELETE SET NULL, mime TEXT NOT NULL, bytes INTEGER NOT NULL,
          width INTEGER NOT NULL, height INTEGER NOT NULL, sha256 TEXT NOT NULL, storage_key TEXT NOT NULL,
          thumbnail_key TEXT NOT NULL, created_at INTEGER NOT NULL, upload_key TEXT, thumb_bytes INTEGER NOT NULL,
          UNIQUE(project_id, uploaded_by, upload_key)
        );`);
      },
    });
    api.migrations.add({
      id: 'production-media.filenames', version: 2,
      up(db) { db.exec('ALTER TABLE production_media ADD COLUMN filename TEXT'); },
    });
    api.routes.add({ id: 'production-media.routes', order: 1, groups: [
      { base: '/api', access: 'authenticated', routes: () => privateRoutes(api.services) },
      { base: '/api/public', access: 'public', routes: shares => publicRoutes(shares, api.services.db) },
    ] });
  },
};

export function readProjectMediaBytes(db: ServerServices['db'], projectId: string, assetId: string, variant: 'full' | 'thumb' = 'full'): Buffer | null {
  if (!assetIdValid(assetId)) return null;
  const asset = db.prepare('SELECT * FROM production_media WHERE project_id = ? AND id = ?').get(projectId, assetId) as Asset | undefined;
  if (!asset) return null;
  try { return readFileSync(join(mediaRoot, imagePaths(assetId)[variant === 'thumb' ? 1 : 0])); }
  catch { return null; }
}

export function hasProjectMedia(db: ServerServices['db'], project: string, assetId: string) {
  return assetIdValid(assetId) && !!db.prepare('SELECT 1 FROM production_media WHERE project_id = ? AND id = ?').get(project, assetId);
}

export { portableMedia, registerMediaRetainer, collectRetainedMedia, gcUnreferencedMedia, defaultMediaGracePeriodMs, type MediaRetainer };
export function publicProjectThumbnail(db: ServerServices['db'], projectId: string, assetId: string) {
  return image(db, projectId, assetId, 'thumb');
}
