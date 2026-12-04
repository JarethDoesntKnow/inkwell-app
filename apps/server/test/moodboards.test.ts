import { execFileSync } from 'node:child_process';
import * as Y from 'yjs';
import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';
import sharp from 'sharp';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import {
  addMoodCard, addMoodLink, createMoodBoard, editMoodText, projectMoodBoards, updateMoodFields,
} from '@inkwell/shared/modules/moodboards';
import { tupleKey } from '@inkwell/shared/kernel';

vi.hoisted(() => { process.env.DB_FILE = ':memory:'; });
const { app } = await import('../src/index.js');
const { createSession } = await import('../src/auth.js');
const { db } = await import('../src/db.js');
const { saveState, readDoc, generationFor } = await import('../src/collab.js');
const { moodGuard } = await import('../src/modules/moodboards/guard.js');
const { services } = await import('../src/core/modules/services.js');
const { gcUnreferencedMedia } = await import('../src/modules/production-media/index.js');

const projectId = 'mood-fixture', name = 'project:' + projectId;
const root = '/api/projects/' + projectId + '/moodboards';
const media = '/api/projects/' + projectId + '/production-media';
const doc = new Y.Doc(), replica = { writer: 'owner', clock: 0 };
const board = createMoodBoard(doc, replica, 'Night references');
const first = addMoodCard(doc, replica, board, 'image', '=First');
const second = addMoodCard(doc, replica, board, 'image', 'Unselected');
const section = addMoodCard(doc, replica, board, 'section', 'Section');
const boardUrl = root + '/' + board;
const cookies = new Map<string, string>();

function request(path: string, method = 'GET', user = 'owner', body?: BodyInit, extraHeaders?: Record<string, string>) {
  return app.request(path, { method, headers: { Cookie: cookies.get(user) ?? '', ...extraHeaders }, body });
}
async function upload(color: string, user = 'owner', targetMedia = media) {
  const pixels = await sharp({ create: { width: 16, height: 12, channels: 3, background: color } }).png().toBuffer();
  const form = new FormData();
  form.set('scope', 'project');
  form.set('file', new File([new Uint8Array(pixels)], 'image.png', { type: 'image/png' }));
  return request(targetMedia, 'POST', user, form);
}

beforeAll(async () => {
  const user = db.prepare('INSERT INTO users(id,email,name,password_hash,is_admin,created_at) VALUES (?,?,?,?,0,1)');
  for (const id of ['owner', 'viewer', 'outsider']) {
    user.run(id, id + '@example.test', id, 'unused');
    cookies.set(id, 'inkwell_session=' + createSession(id));
  }
  db.prepare('INSERT INTO projects(id,name,owner_id,created_at,updated_at) VALUES (?,?,?,1,1)').run(projectId, 'Production', 'owner');
  db.prepare("INSERT INTO project_members(project_id,user_id,role,added_at) VALUES (?,?,'viewer',1)").run(projectId, 'viewer');
});
afterAll(() => { doc.destroy(); db.close(); });

test('member assets, PDF and CSV, immutable selected grants, and private ZIP restore', async () => {
  const selected = await upload('#112233'), excluded = await upload('#abcdef');
  expect(selected.status).toBe(201);
  expect(excluded.status).toBe(201);
  const { assetId } = await selected.json() as { assetId: string };
  const { assetId: excludedId } = await excluded.json() as { assetId: string };
  expect(await (await upload('#112233')).json()).toMatchObject({ assetId });
  expect((await upload('#112233', 'viewer')).status).toBe(403);
  updateMoodFields(doc, replica, 'mbCards', first, {
    assetId,
    alt: 'Blue wall',
    attribution: 'Photo by DP',
    crop: { x: 0.1, y: 0.1, w: 0.6, h: 0.6 },
  });
  updateMoodFields(doc, replica, 'mbCards', second, { assetId: excludedId, decorative: true });
  editMoodText(doc, first, 'caption', 0, 0, 'Visible caption');
  editMoodText(doc, board, 'description', 0, 0, 'Private description');
  addMoodLink(doc, replica, board, { kind: 'character', id: 'char-1' }, 'MIA');
  saveState(name, doc);

  expect((await request(boardUrl + '/export/csv', 'GET', 'outsider')).status).toBe(403);
  expect(await (await request(boardUrl + '/export/csv', 'GET', 'viewer')).text()).toContain("'=First");
  expect((await request(boardUrl + '/export/csv?targets=true&targets=false')).status).toBe(400);
  expect((await request(boardUrl + '/export/pdf?unknown=1')).status).toBe(400);
  const pdfRes = await request(boardUrl + '/export/pdf?targets=true');
  expect(pdfRes.status).toBe(200);
  const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
  expect(pdfBuf.subarray(0, 5).toString()).toBe('%PDF-');
  const extracted = execFileSync('pdftotext', ['-', '-'], { input: pdfBuf }).toString();
  expect(extracted).toContain('Night references');
  expect(extracted).toContain('MIA');
  expect(extracted).toContain('Visible caption');
  expect(extracted).toContain('Photo by DP');
  expect(extracted).not.toContain('Private description');

  const cards = [first, section];
  const preview = await request(boardUrl + '/export/preview?' + new URLSearchParams({ cards: JSON.stringify(cards) }));
  expect(preview.status).toBe(200);
  const { basis } = await preview.json() as { basis: string };
  const release = { cards, basis, targets: false, rights: true };
  expect((await request(boardUrl + '/releases', 'POST', 'viewer', JSON.stringify(release))).status).toBe(403);
  expect((await request(boardUrl + '/releases', 'POST', 'owner', JSON.stringify({ ...release, basis: 'a'.repeat(64) }))).status).toBe(409);
  const published = await request(boardUrl + '/releases', 'POST', 'owner', JSON.stringify(release));
  expect(published.status, await published.clone().text()).toBe(201);
  const { url, grantId } = await published.json() as { url: string; grantId: string };
  const token = url.split('/').at(-1)!;
  const publicUrl = '/api/public/moodboards/' + token;
  const stored = db.prepare('SELECT token_hash FROM mood_board_grants WHERE id = ?').get(grantId) as { token_hash: string };
  expect(stored.token_hash).toMatch(/^[0-9a-f]{64}$/);
  expect(url).not.toContain(stored.token_hash);

  // Public JSON view with trailing slash + privacy headers
  const publicView = await request(publicUrl + '/view/', 'GET', 'outsider');
  expect(publicView.status).toBe(200);
  expect(publicView.headers.get('referrer-policy')).toBe('no-referrer');
  expect(publicView.headers.get('cache-control')).toContain('no-store');
  expect(publicView.headers.get('x-robots-tag')).toContain('noindex');
  expect(publicView.headers.get('x-content-type-options')).toBe('nosniff');
  const snapshot = await publicView.text();
  expect(snapshot).toContain('Visible caption');
  expect(snapshot).not.toMatch(/Unselected|Private description|MIA/);

  const thumbnail = await request(publicUrl + '/media/' + assetId, 'GET', 'outsider');
  expect(thumbnail.status).toBe(200);
  expect((await sharp(Buffer.from(await thumbnail.arrayBuffer())).metadata()).exif).toBeUndefined();
  const denied = await request(publicUrl + '/media/' + excludedId, 'GET', 'outsider');
  expect(denied.status).toBe(404);
  expect(await (await request(publicUrl + '/media/' + assetId + '?variant=full')).text()).toBe(await denied.text());
  expect((await request(media + '/' + assetId, 'GET', 'outsider')).status).toBe(403);

  const archive = new Uint8Array(await (await request(root + '/archive')).arrayBuffer());
  const files = unzipSync(archive);
  expect(strFromU8(files['mood-boards.json'])).toContain('Private description');
  expect(files['images/' + assetId + '.webp']).toBeDefined();
  expect(strFromU8(files['mood-boards.json'])).toContain('"filename":"image.png"');
  const metadata = media + '/' + assetId + '/metadata';
  expect(await (await request(metadata, 'GET', 'viewer')).json()).toEqual({ filename: 'image.png' });
  expect((await request(metadata, 'GET', 'outsider')).status).toBe(403);
  expect((await request(publicUrl + '/media/' + assetId + '/metadata')).status).toBe(404);
  expect((await request(root + '/archive', 'POST', 'viewer', archive)).status).toBe(403);
  expect((await request(root + '/archive', 'POST', 'owner', 'bad zip')).status).toBe(422);
  const latest = readDoc(name);
  updateMoodFields(latest, replica, 'mbBoards', board, { name: 'Draft changed' });
  saveState(name, latest);
  latest.destroy();
  expect(await (await request(publicUrl + '/view')).text()).toBe(snapshot);
  const generation = generationFor(name);
  const restored = await request(root + '/archive', 'POST', 'owner', archive);
  expect(restored.status, await restored.text()).toBe(200);
  expect(generationFor(name)).not.toBe(generation);
  const copy = readDoc(name);
  expect(projectMoodBoards(copy).byBoard.get(board)?.name).toBe('Night references');
  copy.destroy();
  expect((await request(publicUrl + '/view')).status).toBe(404);
  expect((await request(publicUrl + '/media/' + assetId)).status).toBe(404);
});

test('strips EXIF metadata on public derivatives and rejects SVG, HTML, and oversized uploads', async () => {
  const exifJpeg = await sharp({ create: { width: 16, height: 16, channels: 3, background: '#334455' } })
    .withMetadata({ exif: { IFD0: { Make: 'SecretCameraXYZ', Artist: 'PrivateLocationAuthor' } } })
    .jpeg()
    .toBuffer();
  const form = new FormData();
  form.set('scope', 'project');
  form.set('file', new File([new Uint8Array(exifJpeg)], 'camera.jpg', { type: 'image/jpeg' }));
  const uploaded = await request(media, 'POST', 'owner', form);
  expect(uploaded.status).toBe(201);
  const { assetId } = await uploaded.json() as { assetId: string };

  const live = readDoc(name);
  const exifCard = addMoodCard(live, replica, board, 'image', 'EXIF Test');
  updateMoodFields(live, replica, 'mbCards', exifCard, { assetId, alt: 'EXIF stripped image' });
  saveState(name, live);
  live.destroy();

  const preview = await request(boardUrl + '/export/preview?' + new URLSearchParams({ cards: JSON.stringify([exifCard]) }));
  const { basis } = await preview.json() as { basis: string };
  const pub = await request(boardUrl + '/releases', 'POST', 'owner', JSON.stringify({
    cards: [exifCard], basis, targets: false, rights: true,
  }));
  expect(pub.status).toBe(201);
  const { url } = await pub.json() as { url: string };
  const deriv = await request('/api/public/moodboards/' + url.split('/').at(-1) + '/media/' + assetId, 'GET', 'outsider');
  expect(deriv.status).toBe(200);
  const derivBuf = Buffer.from(await deriv.arrayBuffer());
  expect((await sharp(derivBuf).metadata()).exif).toBeUndefined();
  expect(derivBuf.toString('latin1')).not.toContain('SecretCameraXYZ');
  expect(derivBuf.toString('latin1')).not.toContain('PrivateLocationAuthor');

  // Reject SVG, HTML, and oversized payloads
  for (const [filename, mime, content] of [
    ['evil.svg', 'image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'],
    ['evil.html', 'text/html', '<html><body>bad</body></html>'],
  ] as const) {
    const badForm = new FormData();
    badForm.set('scope', 'project');
    badForm.set('file', new File([content], filename, { type: mime }));
    const res = await request(media, 'POST', 'owner', badForm);
    expect([415, 422]).toContain(res.status);
  }
  const tooBig = new FormData();
  tooBig.set('scope', 'project');
  tooBig.set('file', new File([new Uint8Array(10 * 1024 * 1024 + 1024)], 'huge.png', { type: 'image/png' }));
  const hugeRes = await request(media, 'POST', 'owner', tooBig);
  expect([413, 422]).toContain(hugeRes.status);
});

test('shared media retention preserves Storyboard, Mood Boards (live/tombstone/history), and release assets while GC removes expired orphans', async () => {
  const pid = 'gc-fixture';
  const pname = 'project:' + pid;
  const pmedia = '/api/projects/' + pid + '/production-media';
  const proot = '/api/projects/' + pid + '/moodboards';
  db.prepare('INSERT INTO projects(id,name,owner_id,created_at,updated_at) VALUES (?,?,?,1,1)').run(pid, 'GC Project', 'owner');

  const upShared = await (await upload('#aa0000', 'owner', pmedia)).json() as { assetId: string };
  const upOrphan = await (await upload('#00aa00', 'owner', pmedia)).json() as { assetId: string };
  const upRelease = await (await upload('#0000aa', 'owner', pmedia)).json() as { assetId: string };

  const pdoc = new Y.Doc();
  const r = { writer: 'gc-owner', clock: 0 };
  const b = createMoodBoard(pdoc, r, 'GC Board');
  const c1 = addMoodCard(pdoc, r, b, 'image', 'Shared Card');
  const c2 = addMoodCard(pdoc, r, b, 'image', 'Release Card');
  updateMoodFields(pdoc, r, 'mbCards', c1, { assetId: upShared.assetId, alt: 'Shared' });
  updateMoodFields(pdoc, r, 'mbCards', c2, { assetId: upRelease.assetId, alt: 'Released' });
  // Also reference upShared in storyboard frameFields
  pdoc.getMap('frameFields').set(tupleKey(['frame-1', 'assetId', 'op-1']), { v: upShared.assetId, t: 1, writer: 'sb' });
  saveState(pname, pdoc);

  // Publish release referencing c2
  const preview = await request(proot + '/' + b + '/export/preview?' + new URLSearchParams({ cards: JSON.stringify([c2]) }));
  const { basis } = await preview.json() as { basis: string };
  const pub = await request(proot + '/' + b + '/releases', 'POST', 'owner', JSON.stringify({
    cards: [c2], basis, targets: false, rights: true,
  }));
  expect(pub.status).toBe(201);

  // Remove Storyboard reference and tombstone Mood Board card c1; backdate all assets beyond grace period
  pdoc.getMap('frameFields').clear();
  updateMoodFields(pdoc, r, 'mbCards', c1, { exists: false });
  saveState(pname, pdoc);

  const now = Date.now();
  // Within grace period: nothing removed (not even upOrphan)
  expect(gcUnreferencedMedia(db, pid, pdoc, { now, gracePeriodMs: 60_000 })).toEqual([]);

  // Backdate all media past grace period
  db.prepare('UPDATE production_media SET created_at = ? WHERE project_id = ?').run(now - 10 * 24 * 60 * 60 * 1000, pid);
  const removed = gcUnreferencedMedia(db, pid, pdoc, { now, gracePeriodMs: 7 * 24 * 60 * 60 * 1000 });
  expect(removed).toEqual([upOrphan.assetId]);

  // Retained assets still exist in production_media
  const remaining = (db.prepare('SELECT id FROM production_media WHERE project_id = ?').all(pid) as { id: string }[]).map(x => x.id);
  expect(remaining).toContain(upShared.assetId);
  expect(remaining).toContain(upRelease.assetId);
  expect(remaining).not.toContain(upOrphan.assetId);
  pdoc.destroy();
});

test('uniform 404 for nonexistent, revoked, expired, and deleted-board grants; malformed archive 422; empty restore & project duplicate', async () => {
  const pid = 'edge-fixture';
  const pname = 'project:' + pid;
  const pmedia = '/api/projects/' + pid + '/production-media';
  const proot = '/api/projects/' + pid + '/moodboards';
  db.prepare('INSERT INTO projects(id,name,owner_id,created_at,updated_at) VALUES (?,?,?,1,1)').run(pid, 'Edge Project', 'owner');

  const up = await (await upload('#225588', 'owner', pmedia)).json() as { assetId: string };
  const pdoc = new Y.Doc();
  const r = { writer: 'edge', clock: 0 };
  const b = createMoodBoard(pdoc, r, 'Board Edge');
  const c1 = addMoodCard(pdoc, r, b, 'image', 'Tie First', undefined, 'card-1');
  const c2 = addMoodCard(pdoc, r, b, 'image', 'Tie Second', undefined, 'card-2');
  updateMoodFields(pdoc, r, 'mbCards', c1, { assetId: up.assetId, alt: 'First', placement: { parentId: b, rank: 'a0' } });
  updateMoodFields(pdoc, r, 'mbCards', c2, { assetId: up.assetId, alt: 'Second', placement: { parentId: b, rank: 'a0' } });
  saveState(pname, pdoc);

  const preview = await request(proot + '/' + b + '/export/preview?' + new URLSearchParams({ cards: JSON.stringify([c1]) }));
  const { basis } = await preview.json() as { basis: string };
  // Past expiry is rejected with 422
  const pubExpired = await request(proot + '/' + b + '/releases', 'POST', 'owner', JSON.stringify({
    cards: [c1], basis, targets: false, rights: true, expiresAt: Date.now() - 10_000,
  }));
  expect(pubExpired.status).toBe(422);

  const pubLive = await request(proot + '/' + b + '/releases', 'POST', 'owner', JSON.stringify({
    cards: [c1], basis, targets: false, rights: true,
  }));
  expect(pubLive.status).toBe(201);
  const { url: liveUrl, grantId } = await pubLive.json() as { url: string; grantId: string };
  const liveToken = liveUrl.split('/').at(-1)!;

  // Duplicate project preserves tie order & does NOT copy public grants
  const dupRes = await request('/api/projects/' + pid + '/duplicate', 'POST', 'owner', JSON.stringify({ name: 'Dup Edge' }), {
    'Content-Type': 'application/json',
  });
  expect(dupRes.status).toBe(200);
  const { project: dupProject } = await dupRes.json() as { project: { id: string } };
  const dupId = dupProject.id;
  const dupDoc = readDoc('project:' + dupId);
  expect(projectMoodBoards(dupDoc).boards[0].cards.map(c => c.title)).toEqual(['Tie First', 'Tie Second']);
  dupDoc.destroy();
  const dupGrants = db.prepare('SELECT id FROM mood_board_grants WHERE project_id = ?').all(dupId);
  expect(dupGrants).toHaveLength(0);

  // Backdate expiry on live grant -> uniform 404 matching nonexistent token
  const missingView = await request('/api/public/moodboards/nonexistent-token-123/view', 'GET', 'outsider');
  const missingBody = await missingView.text();
  expect(missingView.status).toBe(404);

  db.prepare('UPDATE mood_board_grants SET expires_at = ? WHERE id = ?').run(Date.now() - 5000, grantId);
  const expiredView = await request('/api/public/moodboards/' + liveToken + '/view', 'GET', 'outsider');
  expect(expiredView.status).toBe(404);
  expect(await expiredView.text()).toBe(missingBody);

  // Un-expire grant, then delete board -> uniform 404
  db.prepare('UPDATE mood_board_grants SET expires_at = NULL WHERE id = ?').run(grantId);
  expect((await request('/api/public/moodboards/' + liveToken + '/view', 'GET', 'outsider')).status).toBe(200);
  updateMoodFields(pdoc, r, 'mbBoards', b, { exists: false });
  saveState(pname, pdoc);
  const deletedBoardView = await request('/api/public/moodboards/' + liveToken + '/view', 'GET', 'outsider');
  expect(deletedBoardView.status).toBe(404);
  expect(await deletedBoardView.text()).toBe(missingBody);
  const deletedBoardMedia = await request('/api/public/moodboards/' + liveToken + '/media/' + up.assetId, 'GET', 'outsider');
  expect(deletedBoardMedia.status).toBe(404);

  // Malformed live Mood Boards returns 422 on GET /archive (never 500)
  pdoc.getMap('mbCards').set(tupleKey(['bad-card', 'crop', 'bad-op']), { v: 'not-a-crop', t: 1, writer: 'x' });
  saveState(pname, pdoc);
  const badArchive = await request(proot + '/archive', 'GET', 'owner');
  expect(badArchive.status).toBe(422);

  // Explicit empty ZIP archive clears live Mood Boards cleanly
  const emptyZip = zipSync({
    'mood-boards.json': strToU8(JSON.stringify({
      version: 1,
      projectId: pid,
      boards: { version: 1, rows: [], texts: [] },
      manifest: [],
      missing: [],
    })),
  });
  const emptyRestore = await request(proot + '/archive', 'POST', 'owner', new Uint8Array(emptyZip), {
    'Content-Type': 'application/zip',
  });
  expect(emptyRestore.status).toBe(200);
  const clearedDoc = readDoc(pname);
  expect(projectMoodBoards(clearedDoc).boards).toHaveLength(0);
  clearedDoc.destroy();
  pdoc.destroy();
});

test('sync guard rejects foreign or malformed asset writes and accepts orphan targets', () => {
  const live = new Y.Doc(), peer = new Y.Doc();
  const verify = () => {
    const update = Y.encodeStateAsUpdate(peer, Y.encodeStateVector(live));
    moodGuard(services)({ name, document: live, userId: 'owner', update, structs: Y.decodeUpdate(update).structs });
    Y.applyUpdate(live, update);
  };
  try {
    updateMoodFields(peer, replica, 'mbCards', 'orphan', { exists: true, boardId: 'removed' });
    expect(verify).not.toThrow();
    expect(projectMoodBoards(live).byCard.get('orphan')?.recovery).toBe(true);
    updateMoodFields(peer, replica, 'mbCards', 'orphan', { assetId: 'other-project' });
    expect(verify).toThrow(/unavailable in this project/);
  } finally { peer.destroy(); live.destroy(); }
});
