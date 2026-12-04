import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as Y from 'yjs';
import sharp from 'sharp';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { anchorShot, shotSources, writeFields } from '@inkwell/shared/modules/shot-list';
import { replaceScriptInYdoc } from '@inkwell/shared/kernel';

const temporary = mkdtempSync(join(tmpdir(), 'inkwell-media-test-'));
let app: typeof import('./index.js')['app'];
let database: typeof import('./db.js')['db'];
let saveState: typeof import('./collab.js')['saveState'];
let cookie = '', guestCookie = '', projectId = '', docId = '';

const json = (body: unknown, session = cookie) => ({
  method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: session }, body: JSON.stringify(body),
});
const endpoint = () => '/api/projects/' + projectId + '/production-media';
const shares = () => '/api/projects/' + projectId + '/share-links';

function upload(bytes: Uint8Array, mime = 'image/png', options: { cookie?: string; origin?: string; key?: string; doc?: string } = {}) {
  const form = new FormData();
  form.set('docId', options.doc ?? docId);
  form.set('file', new File([new Uint8Array(bytes)], 'test.png', { type: mime }));
  const headers = new Headers({ Cookie: options.cookie ?? cookie });
  if (bytes.byteLength > 10 * 1024 * 1024) headers.set('Content-Length', String(bytes.byteLength));
  if (options.origin) headers.set('Origin', options.origin);
  if (options.key) headers.set('Idempotency-Key', options.key);
  return app.request(endpoint(), { method: 'POST', headers, body: form });
}

beforeAll(async () => {
  vi.stubEnv('DATA_DIR', temporary);
  vi.stubEnv('DB_FILE', join(temporary, 'media.sqlite'));
  vi.stubEnv('BACKUP_ENABLED', '0');
  vi.stubEnv('PRODUCTION_MEDIA_QUOTA_BYTES', '10000');
  ({ app } = await import('./index.js'));
  ({ db: database } = await import('./db.js'));
  ({ saveState } = await import('./collab.js'));
  const setup = await app.request('/api/setup', json({ name: 'Owner', email: 'owner@example.com', password: 'secure1234' }));
  expect(setup.status).toBe(200);
  cookie = setup.headers.get('set-cookie')!.split(';')[0];
  const guest = await app.request('/api/auth/signup', json({ name: 'Viewer', email: 'viewer@example.com', password: 'secure1234' }, ''));
  expect(guest.status).toBe(200);
  guestCookie = guest.headers.get('set-cookie')!.split(';')[0];
  const guestId = (await guest.json() as { user: { id: string } }).user.id;
  const project = await app.request('/api/projects', json({ name: 'Coverage' }));
  const created = (await project.json()) as { project: { id: string; documents: { id: string; kind: string }[] } };
  projectId = created.project.id;
  docId = created.project.documents.find(doc => doc.kind === 'script')!.id;
  database.prepare('INSERT INTO project_members (project_id, user_id, role, added_at) VALUES (?, ?, ?, ?)').run(projectId, guestId, 'viewer', Date.now());
});

afterAll(() => {
  database?.close();
  vi.unstubAllEnvs();
  rmSync(temporary, { recursive: true, force: true });
});

const png = () => sharp({ create: { width: 10, height: 12, channels: 3, background: 'orange' } }).png().toBuffer();

test('upload checks cookie, editor role, origin, payload and script ownership before writing', async () => {
  const bytes = await png();
  expect((await upload(bytes, 'image/png', { cookie: '' })).status).toBe(401);
  expect((await upload(bytes, 'image/png', { cookie: guestCookie })).status).toBe(403);
  expect((await upload(bytes, 'image/png', { origin: 'https://elsewhere.invalid' })).status).toBe(403);
  expect((await upload(bytes, 'image/png', { doc: 'unknown' })).status).toBe(404);
  expect((await app.request(endpoint(), json({ file: 'not multipart' }))).status).toBe(400);
  expect((await upload(new Uint8Array(), 'image/png')).status).toBe(400);
  expect((await upload(bytes, 'image/jpeg')).status).toBe(415);
  expect((await upload(Buffer.from('<html>'), 'image/png')).status).toBe(415);
  expect((await upload(bytes.subarray(0, 8))).status).toBe(422);
  expect((await upload(Buffer.alloc(11 * 1024 * 1024))).status).toBe(413);
  const stream = new ReadableStream<Uint8Array>({ start(controller) {
    for (let i = 0; i < 11; i++) controller.enqueue(new Uint8Array(1024 * 1024));
    controller.close();
  } });
  const request = new Request('http://localhost' + endpoint(), {
    method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'multipart/form-data; boundary=x' },
    body: stream, duplex: 'half',
  } as RequestInit);
  expect((await app.fetch(request)).status).toBe(413);
  const large = await sharp({ create: { width: 8193, height: 1, channels: 3, background: '#fff' } }).png().toBuffer();
  expect((await upload(large)).status).toBe(422);
});

test('asset retries reuse canonical bytes and cannot read arbitrary paths', async () => {
  const jpeg = await sharp({ create: { width: 4, height: 8, channels: 3, background: 'white' } })
    .withMetadata({ orientation: 6 }).jpeg().toBuffer();
  const first = await upload(jpeg, 'image/jpeg', { key: 'lost-response' });
  expect(first.status).toBe(201);
  const asset = (await first.json()) as { assetId: string; width: number; height: number };
  expect(asset).toMatchObject({ width: 8, height: 4 });
  expect(await (await upload(jpeg, 'image/jpeg', { key: 'lost-response' })).json()).toEqual(asset);
  const read = await app.request(endpoint() + '/' + asset.assetId + '?variant=thumb', { headers: { Cookie: guestCookie } });
  expect(read.status).toBe(200);
  expect(read.headers.get('Cache-Control')).toBe('no-store');
  expect(read.headers.get('X-Content-Type-Options')).toBe('nosniff');
  const metadata = await sharp(Buffer.from(await read.arrayBuffer())).metadata();
  expect(metadata).toMatchObject({ format: 'webp', width: 8, height: 4 });
  expect(metadata.exif).toBeUndefined();
  expect((await app.request(endpoint() + '/..%2f..%2finkwell.db', { headers: { Cookie: cookie } })).status).toBe(404);
  expect((await app.request(endpoint() + '/' + asset.assetId + '?variant=../../db', { headers: { Cookie: cookie } })).status).toBe(404);
  const noise = new Uint8Array(256 * 256 * 3);
  for (let offset = 0; offset < noise.length; offset += 65536) crypto.getRandomValues(noise.subarray(offset, offset + 65536));
  const noisy = await sharp(noise, { raw: { width: 256, height: 256, channels: 3 } }).png().toBuffer();
  expect((await upload(noisy)).status).toBe(409);
});

test('public media and share use the same DTO scope and deny expired and revoked links', async () => {
  const attached = (await (await upload(await png())).json()) as { assetId: string };
  const other = (await (await upload(await png())).json()) as { assetId: string };
  const script = parseFountain('INT. STUDIO - DAY\n\nPrivate screenplay action.');
  const source = shotSources(script);
  const document = new Y.Doc(), project = new Y.Doc();
  replaceScriptInYdoc(document, script);
  const shot = anchorShot(project, docId, source, [[...source.printable.keys()][1]], () => false, { title: 'Master' });
  const attachment = crypto.randomUUID();
  writeFields(project, docId, [
    ['shotImageFields', attachment, 'exists', true], ['shotImageFields', attachment, 'shotId', shot],
    ['shotImageFields', attachment, 'assetId', attached.assetId], ['shotImageFields', attachment, 'position', 'a0'],
  ]);
  saveState('doc:' + docId, document);
  saveState('project:' + projectId, project);
  expect((await app.request(shares(), json({ kind: 'shot-list', docId }, guestCookie))).status).toBe(403);
  expect((await app.request(shares(), json({ kind: 'shot-list', docId, resourceId: 'other' }))).status).toBe(404);
  const result = await app.request(shares(), json({ kind: 'shot-list', docId }));
  expect(result.status).toBe(200);
  const { link } = (await result.json()) as { link: { token: string } };
  const publicUrl = '/api/public/share/' + link.token;
  const asset = publicUrl + '/media/' + attached.assetId;
  const share = await app.request(publicUrl);
  expect(share.status).toBe(200);
  expect(await share.text()).not.toContain('Private screenplay action.');
  expect((await app.request(asset)).status).toBe(200);
  expect((await app.request(publicUrl + '/media/' + other.assetId)).status).toBe(404);
  writeFields(project, docId, [['shotImageFields', attachment, 'deleted', true]]);
  saveState('project:' + projectId, project);
  expect((await app.request(asset)).status).toBe(404);
  writeFields(project, docId, [['shotImageFields', attachment, 'deleted', false]]);
  saveState('project:' + projectId, project);
  database.prepare('UPDATE share_links SET expires_at = ? WHERE token = ?').run(Date.now() - 1000, link.token);
  expect((await app.request(asset)).status).toBe(404);
  expect((await app.request(publicUrl)).status).toBe(404);
  database.prepare('UPDATE share_links SET expires_at = NULL WHERE token = ?').run(link.token);
  expect((await app.request(shares() + '/' + link.token, { method: 'DELETE', headers: { Cookie: cookie } })).status).toBe(200);
  expect((await app.request(asset)).status).toBe(404);
  expect((await app.request(publicUrl)).status).toBe(404);
  project.destroy(); document.destroy();
});

test('JSON, FDX and native packages stage complete image bytes in another project', async () => {
  const targetRequest = await app.request('/api/projects', json({ name: 'Destination' }));
  const target = (await targetRequest.json()) as { project: { id: string } };
  const pid = target.project.id;
  const original = '/api/docs/' + docId + '/export/';
  const { unzipSync, zipSync, strToU8 } = await import('fflate');
  function importFile(name: string, data: ArrayBuffer | Uint8Array) {
    const form = new FormData();
    form.set('file', new File([new Uint8Array(data)], name));
    return app.request('/api/projects/' + pid + '/import', { method: 'POST', headers: { Cookie: cookie }, body: form });
  }
  const initial = database.prepare('SELECT count(*) AS count FROM documents WHERE project_id = ?').get(pid);
  for (const [format, suffix] of [['json', '.json'], ['fdx', '.fdx'], ['production-package', '.inkwell-production.zip']] as const) {
    const response = await app.request(original + format, { headers: { Cookie: cookie } });
    expect(response.status).toBe(200);
    const bytes = await response.arrayBuffer();
    if (format === 'production-package') {
      const files = unzipSync(new Uint8Array(bytes));
      expect(Object.keys(files).some(name => name.startsWith('media/'))).toBe(true);
      const traversal = { ...files, '../bad': strToU8('outside') };
      expect((await importFile('bad' + suffix, zipSync(traversal))).status).toBe(422);
    }
    const copied = await importFile('Coverage' + suffix, bytes);
    expect(copied.status, await copied.clone().text()).toBe(200);
    const { document } = (await copied.json()) as { document: { id: string } };
    const shared = await app.request('/api/projects/' + pid + '/share-links', json({ kind: 'shot-list', docId: document.id }));
    const { link } = (await shared.json()) as { link: { token: string } };
    const resource = '/api/public/share/' + link.token;
    const dto = (await (await app.request(resource)).json()) as { data: { shots: { images: { assetId: string }[] }[] } };
    const asset = dto.data.shots[0].images[0].assetId;
    const got = await app.request(resource + '/media/' + asset);
    expect(got.status).toBe(200);
    expect(got.headers.get('Content-Type')).toBe('image/webp');
  }
  expect(database.prepare('SELECT count(*) AS count FROM documents WHERE project_id = ?').get(pid))
    .toEqual({ count: (initial as { count: number }).count + 3 });
});

test('server backup and duplication preserve verified image bytes and scope', async () => {
  const backup = await app.request('/api/admin/backups', json({}));
  expect(backup.status, await backup.clone().text()).toBe(200);
  const { file } = (await backup.json()) as { file: string };
  expect(file).toBeTruthy();
  const downloaded = await app.request('/api/admin/backups/' + encodeURIComponent(file), { headers: { Cookie: cookie } });
  expect(downloaded.status).toBe(200);
  const { unzipSync, strFromU8 } = await import('fflate');
  const files = unzipSync(new Uint8Array(await downloaded.arrayBuffer()));
  const prefix = Object.keys(files).find(path => path.endsWith(projectId + '/media/manifest.json'))!;
  expect(prefix).toBeTruthy();
  const assets = JSON.parse(strFromU8(files[prefix])) as { assetId: string; path: string; sha256: string }[];
  expect(assets.length).toBeGreaterThan(0);
  const { createHash } = await import('node:crypto');
  for (const asset of assets) {
    const path = prefix.slice(0, -'media/manifest.json'.length) + asset.path;
    expect(createHash('sha256').update(files[path]).digest('hex')).toBe(asset.sha256);
  }
  const copy = await app.request('/api/projects/' + projectId + '/duplicate', json({}));
  expect(copy.status, await copy.clone().text()).toBe(200);
  const { project } = (await copy.json()) as { project: { id: string; documents: { id: string }[] } };
  const links = await app.request('/api/projects/' + project.id + '/share-links', { headers: { Cookie: cookie } });
  expect(await links.json()).toEqual({ links: [] });
  const copied = database.prepare('SELECT id, sha256 FROM production_media WHERE project_id = ?').all(project.id) as { id: string; sha256: string }[];
  expect(copied.map(row => row.sha256).sort()).toEqual(assets.map(row => row.sha256).sort());
  expect(copied.every(row => !assets.some(asset => row.id === asset.assetId))).toBe(true);
  const csv = await app.request('/api/docs/' + project.documents[0].id + '/shot-list/csv', { headers: { Cookie: cookie } });
  expect(await csv.text()).toContain('Master');
  const pdf = await app.request('/api/docs/' + project.documents[0].id + '/shot-list/pdf', { headers: { Cookie: cookie } });
  expect(pdf.status).toBe(200);
  const { extractPdfItems } = await import('./modules/pdf/public.js');
  const extracted = await extractPdfItems(new Uint8Array(await pdf.arrayBuffer()));
  expect(extracted.items.map(item => item.str).join(' ')).toContain('Master');
  expect(extracted.items.map(item => item.str).join(' ')).toContain('1 unestimated');
});

test('the sync validation doorway refuses a new reference to another writer’s locked source', async () => {
  const script = parseFountain('INT. ROOM - DAY\n\nLocked line.');
  const source = shotSources(script);
  const line = [...source.printable.keys()][1];
  source.lines.get(line)!.lockedBy = 'lock-holder';
  const serverScript = new Y.Doc();
  replaceScriptInYdoc(serverScript, script);
  saveState('doc:' + docId, serverScript);
  const project = new Y.Doc(), client = new Y.Doc();
  anchorShot(client, docId, source, [line], () => false, { title: 'Forbidden coverage' });
  const { defaultServerModules } = await import('./bootstrap/modules.js');
  const validation = defaultServerModules().validators.get('shot-list.text')!;
  const input = { name: 'project:' + projectId, document: project, structs: Y.decodeUpdate(Y.encodeStateAsUpdate(client)).structs };
  expect(() => validation.beforeUpdate!({ ...input, userId: 'different-writer' })).toThrow('A shot source line is locked.');
  expect(() => validation.beforeUpdate!({ ...input, userId: 'lock-holder' })).not.toThrow();
  expect(project.share.size).toBe(0);
  serverScript.destroy(); project.destroy(); client.destroy();
});
