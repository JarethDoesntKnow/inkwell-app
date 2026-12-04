import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as Y from 'yjs';
import sharp from 'sharp';
import { PDFDocument } from '@cantoo/pdf-lib';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { anchorShot, shotSources, writeFields } from '@inkwell/shared/modules/shot-list';
import { createFrame, projectStoryboard, setFrameDeleted, setStoryboardTitle } from '@inkwell/shared/modules/storyboard';
import { replaceScriptInYdoc, ydocToScript } from '@inkwell/shared/kernel';

const temporary = mkdtempSync(join(tmpdir(), 'inkwell-storyboard-test-'));
let app: typeof import('./index.js')['app'];
let database: typeof import('./db.js')['db'];
let saveState: typeof import('./collab.js')['saveState'];
let readDoc: typeof import('./collab.js')['readDoc'];
let cookie = '', guestCookie = '', projectId = '', docId = '';

const json = (body: unknown, session = cookie) => ({
  method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: session }, body: JSON.stringify(body),
});

async function uploadImage(color: string, doc = docId) {
  const bytes = await sharp({ create: { width: 40, height: 24, channels: 3, background: color } }).png().toBuffer();
  const form = new FormData();
  form.set('docId', doc);
  form.set('file', new File([new Uint8Array(bytes)], `${color}.png`, { type: 'image/png' }));
  const res = await app.request(`/api/projects/${projectId}/production-media`, {
    method: 'POST', headers: { Cookie: cookie }, body: form,
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { assetId: string }).assetId;
}

beforeAll(async () => {
  vi.stubEnv('DATA_DIR', temporary);
  vi.stubEnv('DB_FILE', join(temporary, 'storyboard.sqlite'));
  vi.stubEnv('BACKUP_ENABLED', '0');
  ({ app } = await import('./index.js'));
  ({ db: database } = await import('./db.js'));
  ({ saveState, readDoc } = await import('./collab.js'));

  const setup = await app.request('/api/setup', json({ name: 'Owner', email: 'owner@example.com', password: 'secure1234' }));
  expect(setup.status).toBe(200);
  cookie = setup.headers.get('set-cookie')!.split(';')[0];

  const guest = await app.request('/api/auth/signup', json({ name: 'Viewer', email: 'viewer@example.com', password: 'secure1234' }, ''));
  expect(guest.status).toBe(200);
  guestCookie = guest.headers.get('set-cookie')!.split(';')[0];
  const guestId = (await guest.json() as { user: { id: string } }).user.id;

  const project = await app.request('/api/projects', json({ name: 'Storyboard Studio' }));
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

test('storyboard shares expose only allowed frame DTOs and isolate frame media from shot reference images', async () => {
  const script = parseFountain('INT. HARBOR - NIGHT\n\nSECRET SCRIPT DIALOGUE NEVER SHARED.\n\nEXT. PIER - DAWN\n\nSecond scene line.');
  const scriptDoc = new Y.Doc();
  replaceScriptInYdoc(scriptDoc, script);
  saveState('doc:' + docId, scriptDoc);

  const source = shotSources(script);
  const lines = [...source.printable.keys()];
  const frameAsset = await uploadImage('steelblue');
  const shotRefAsset = await uploadImage('crimson');
  const deletedFrameAsset = await uploadImage('forestgreen');

  const projectDoc = new Y.Doc();
  const shotId = anchorShot(projectDoc, docId, source, [lines[1]], () => false, { title: 'Opening wide' });
  const emptyShotId = anchorShot(projectDoc, docId, source, [lines[3]], () => false, { title: 'Empty shot' });
  // Attach a shot reference image and private shot notes on shotId.
  const refImgId = crypto.randomUUID();
  writeFields(projectDoc, docId, [
    ['shotImageFields', refImgId, 'exists', true],
    ['shotImageFields', refImgId, 'shotId', shotId],
    ['shotImageFields', refImgId, 'assetId', shotRefAsset],
    ['shotImageFields', refImgId, 'position', 'a0'],
  ]);
  projectDoc.getText('shotNotes:' + JSON.stringify([docId, shotId])).insert(0, 'PRIVATE SHOT NOTES');
  setStoryboardTitle(projectDoc, docId, 'Harbor Boards');
  const activeFrameId = createFrame(projectDoc, docId, shotId, { assetId: frameAsset, caption: 'Fog rolls across the dock.', alt: 'Wide harbor frame' });
  createFrame(projectDoc, docId, shotId, { assetId: null, caption: 'Pending artist sketch.' });
  const deletedFrameId = createFrame(projectDoc, docId, shotId, { assetId: deletedFrameAsset, caption: 'Deleted frame caption' });
  setFrameDeleted(projectDoc, docId, deletedFrameId, true);
  saveState('project:' + projectId, projectDoc);

  // Viewer cannot create a storyboard share link.
  expect((await app.request(`/api/projects/${projectId}/share-links`, json({ kind: 'storyboard', docId }, guestCookie))).status).toBe(403);

  // Owner creates both a storyboard share and a shot-list share.
  const boardShareRes = await app.request(`/api/projects/${projectId}/share-links`, json({ kind: 'storyboard', docId, label: 'Art dept' }));
  expect(boardShareRes.status).toBe(200);
  const boardToken = ((await boardShareRes.json()) as { link: { token: string } }).link.token;

  const shotShareRes = await app.request(`/api/projects/${projectId}/share-links`, json({ kind: 'shot-list', docId, label: 'Camera' }));
  expect(shotShareRes.status).toBe(200);
  const shotToken = ((await shotShareRes.json()) as { link: { token: string } }).link.token;

  // Logged-out storyboard share payload contains only allowed DTO fields.
  const pubRes = await app.request(`/api/public/share/${boardToken}`);
  expect(pubRes.status).toBe(200);
  expect(pubRes.headers.get('cache-control')).toContain('no-store');
  const pubJson = await pubRes.json() as {
    kind: string;
    data: {
      title: string; shotCount: number; frameCount: number; blankFrameCount: number; emptyShotCount: number;
      groups: { shotLabel: string; frames: { assetId: string | null; caption: string; alt: string }[] }[];
    };
  };
  const serialized = JSON.stringify(pubJson);
  expect(pubJson.kind).toBe('storyboard');
  expect(pubJson.data.title).toBe('Harbor Boards');
  expect(pubJson.data.shotCount).toBe(2);
  expect(pubJson.data.frameCount).toBe(2);
  expect(pubJson.data.blankFrameCount).toBe(1);
  expect(pubJson.data.emptyShotCount).toBe(1);
  expect(serialized).not.toContain('SECRET SCRIPT DIALOGUE');
  expect(serialized).not.toContain('PRIVATE SHOT NOTES');
  expect(serialized).not.toContain('Deleted frame caption');
  expect(serialized).not.toContain(shotRefAsset);
  expect(serialized).not.toContain(deletedFrameAsset);
  expect(serialized).not.toContain(activeFrameId);
  expect(serialized).not.toContain(shotId);
  expect(serialized).not.toContain(emptyShotId);

  // Storyboard share allows active frame image, denies shot reference image and deleted frame image.
  const allowedImg = await app.request(`/api/public/share/${boardToken}/media/${frameAsset}?variant=thumb`);
  expect(allowedImg.status).toBe(200);
  expect(allowedImg.headers.get('content-type')).toBe('image/webp');
  expect(allowedImg.headers.get('x-content-type-options')).toBe('nosniff');
  expect(allowedImg.headers.get('cache-control')).toBe('no-store');
  expect(allowedImg.headers.get('referrer-policy')).toBe('no-referrer');

  expect((await app.request(`/api/public/share/${boardToken}/media/${shotRefAsset}`)).status).toBe(404);
  expect((await app.request(`/api/public/share/${boardToken}/media/${deletedFrameAsset}`)).status).toBe(404);
  // Shot-list share cannot access storyboard frame image.
  expect((await app.request(`/api/public/share/${shotToken}/media/${frameAsset}`)).status).toBe(404);
  expect((await app.request(`/api/public/share/${shotToken}/media/${shotRefAsset}`)).status).toBe(200);

  // Revoking the storyboard share denies both JSON and media uniformly.
  expect((await app.request(`/api/projects/${projectId}/share-links/${boardToken}`, {
    method: 'DELETE', headers: { Cookie: cookie },
  })).status).toBe(200);
  const revokedShare = await app.request(`/api/public/share/${boardToken}`);
  const unknownShare = await app.request('/api/public/share/nonexistent-token-12345');
  expect(revokedShare.status).toBe(404);
  expect(unknownShare.status).toBe(404);
  expect(await revokedShare.text()).toBe(await unknownShare.text());
  expect((await app.request(`/api/public/share/${boardToken}/media/${frameAsset}`)).status).toBe(404);

  scriptDoc.destroy();
  projectDoc.destroy();
});

test('storyboard PDF route supports 2/4/6 layouts, validates query params, and handles missing images explicitly', async () => {
  // Auth & validation checks.
  expect((await app.request(`/api/docs/${docId}/storyboard/pdf`)).status).toBe(401);
  expect((await app.request(`/api/docs/${docId}/storyboard/pdf?layout=5`, { headers: { Cookie: cookie } })).status).toBe(400);
  expect((await app.request(`/api/docs/${docId}/storyboard/pdf?paper=tabloid`, { headers: { Cookie: cookie } })).status).toBe(400);

  // Viewer can export valid layouts (2, 4, 6).
  for (const layout of [2, 4, 6] as const) {
    const res = await app.request(`/api/docs/${docId}/storyboard/pdf?layout=${layout}`, { headers: { Cookie: guestCookie } });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    const bytes = new Uint8Array(await res.arrayBuffer());
    const parsed = await PDFDocument.load(bytes);
    // 2 frames + 1 empty shot = 3 cells -> layout 2 needs 2 pages; layout 4/6 need 1 page.
    expect(parsed.getPageCount()).toBe(layout === 2 ? 2 : 1);
  }

  // builder: Strict mode still rejects missing bytes. Default export now renders a placeholder.
  const projectDoc = readDoc('project:' + projectId);
  const scriptDoc = readDoc('doc:' + docId);
  const proj = projectStoryboard(projectDoc, docId, shotSources(ydocToScript(scriptDoc)));
  const missingFrameId = createFrame(projectDoc, docId, proj.activeShots[0].id, {
    assetId: '99999999-9999-4999-8999-999999999999',
    caption: 'Missing media frame',
  });
  saveState('project:' + projectId, projectDoc);

  const failed = await app.request(`/api/docs/${docId}/storyboard/pdf?placeholders=false`, { headers: { Cookie: cookie } });
  expect(failed.status).toBe(422);
  expect(await failed.text()).toContain('99999999');

  const withPlaceholders = await app.request(`/api/docs/${docId}/storyboard/pdf`, { headers: { Cookie: cookie } });
  expect(withPlaceholders.status).toBe(200);

  // Clean up missing frame so subsequent portable exports stay healthy.
  setFrameDeleted(projectDoc, docId, missingFrameId, true);
  saveState('project:' + projectId, projectDoc);
  // Actually remove the missing asset reference from the deleted frame too so portable collect doesn't fail on nonexistent DB asset.
  writeFields(projectDoc, docId, [['frameFields', missingFrameId, 'assetId', null]]);
  saveState('project:' + projectId, projectDoc);

  projectDoc.destroy();
  scriptDoc.destroy();
});

test('portable JSON, FDX, package round-trip, missing-dependency rejection, and project duplication preserve storyboard data and media', async () => {
  // 1. Export JSON, FDX, and production package.
  const jsonExport = await app.request(`/api/docs/${docId}/export/json`, { headers: { Cookie: cookie } });
  expect(jsonExport.status).toBe(200);
  const jsonText = await jsonExport.text();
  const parsedJson = JSON.parse(jsonText) as { document: { meta: { extensions?: { modules?: Record<string, unknown> }; storyboard?: unknown; shotList?: unknown } } };
  expect(parsedJson.document.meta.extensions?.modules?.['storyboard.entries']).toBeDefined();

  const fdxExport = await app.request(`/api/docs/${docId}/export/fdx`, { headers: { Cookie: cookie } });
  expect(fdxExport.status).toBe(200);
  const fdxBytes = new Uint8Array(await fdxExport.arrayBuffer());

  const pkgExport = await app.request(`/api/docs/${docId}/export/production-package`, { headers: { Cookie: cookie } });
  expect(pkgExport.status).toBe(200);
  const pkgBytes = new Uint8Array(await pkgExport.arrayBuffer());

  // 2. Reject a mutated JSON that strips shot-list while keeping storyboard frames (atomic 422).
  const mutated = structuredClone(parsedJson);
  delete mutated.document.meta.shotList;
  if (mutated.document.meta.extensions?.modules) delete mutated.document.meta.extensions.modules['shot-list.entries'];
  const badForm = new FormData();
  badForm.set('file', new File([JSON.stringify(mutated)], 'orphan-board.json', { type: 'application/json' }));
  const badImport = await app.request(`/api/projects/${projectId}/import`, {
    method: 'POST', headers: { Cookie: cookie }, body: badForm,
  });
  expect(badImport.status).toBe(422);

  // 3. Import FDX and production package into a fresh second project and verify frames + images resolve!
  const p2Res = await app.request('/api/projects', json({ name: 'Import Target' }));
  const p2 = ((await p2Res.json()) as { project: { id: string } }).project.id;

  for (const [filename, bytes, mime] of [
    ['harbor.fdx', fdxBytes, 'application/xml'],
    ['harbor.inkwell-production.zip', pkgBytes, 'application/zip'],
  ] as const) {
    const form = new FormData();
    form.set('file', new File([bytes], filename, { type: mime }));
    const imp = await app.request(`/api/projects/${p2}/import`, {
      method: 'POST', headers: { Cookie: cookie }, body: form,
    });
    expect(imp.status).toBe(200);
    const importedDocId = ((await imp.json()) as { document: { id: string } }).document.id;
    const targetProject = readDoc('project:' + p2);
    const targetScript = readDoc('doc:' + importedDocId);
    const proj = projectStoryboard(targetProject, importedDocId, shotSources(ydocToScript(targetScript)));
    expect(proj.title).toBe('Harbor Boards');
    expect(proj.groups.length).toBe(2);
    expect(proj.active.length).toBe(2);
    expect(proj.active[0].caption).toBe('Fog rolls across the dock.');
    expect(proj.active[0].alt).toBe('Wide harbor frame');
    expect(proj.active[0].assetId).toBeTruthy();
    // Image must be readable in the target project!
    const imgRes = await app.request(`/api/projects/${p2}/production-media/${proj.active[0].assetId}`, { headers: { Cookie: cookie } });
    expect(imgRes.status).toBe(200);
    targetProject.destroy();
    targetScript.destroy();
  }

  // 4. Project duplication remaps shot IDs, frame IDs, and asset IDs cleanly, copies bytes, and does NOT copy share links.
  const dupRes = await app.request(`/api/projects/${projectId}/duplicate`, json({ name: 'Duplicated Studio' }));
  expect(dupRes.status).toBe(200);
  const dupBody = (await dupRes.json()) as { project: { id: string; documents: { id: string; kind: string }[] } };
  const dupProjectId = dupBody.project.id;
  const dupDocId = dupBody.project.documents.find(d => d.kind === 'script')!.id;

  const origProjDoc = readDoc('project:' + projectId);
  const origScriptDoc = readDoc('doc:' + docId);
  const dupProjDoc = readDoc('project:' + dupProjectId);
  const dupScriptDoc = readDoc('doc:' + dupDocId);

  const origBoard = projectStoryboard(origProjDoc, docId, shotSources(ydocToScript(origScriptDoc)));
  const dupBoard = projectStoryboard(dupProjDoc, dupDocId, shotSources(ydocToScript(dupScriptDoc)));

  expect(dupBoard.title).toBe('Harbor Boards');
  expect(dupBoard.groups.length).toBe(origBoard.groups.length);
  expect(dupBoard.active.length).toBe(origBoard.active.length);
  expect(dupBoard.active[0].caption).toBe('Fog rolls across the dock.');
  expect(dupBoard.active[0].id).not.toBe(origBoard.active[0].id);
  expect(dupBoard.active[0].shotId).not.toBe(origBoard.active[0].shotId);
  expect(dupBoard.active[0].assetId).toBeTruthy();
  expect(dupBoard.active[0].assetId).not.toBe(origBoard.active[0].assetId);

  // Share links are NOT copied.
  const dupShares = await app.request(`/api/projects/${dupProjectId}/share-links`, { headers: { Cookie: cookie } });
  expect(((await dupShares.json()) as { links: unknown[] }).links).toEqual([]);

  // Duplicated image is independently served under the duplicated project.
  const dupImg = await app.request(`/api/projects/${dupProjectId}/production-media/${dupBoard.active[0].assetId}`, { headers: { Cookie: cookie } });
  expect(dupImg.status).toBe(200);

  origProjDoc.destroy();
  origScriptDoc.destroy();
  dupProjDoc.destroy();
  dupScriptDoc.destroy();
});
