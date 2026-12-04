import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as Y from 'yjs';
import sharp from 'sharp';
import { replaceScriptInYdoc } from '@inkwell/shared/kernel';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { anchorShot, shotSources, writeFields } from '@inkwell/shared/modules/shot-list';
import {
  createFrame,
  setFrameAsset,
  setFrameDeleted,
  setStoryboardTitle,
} from '@inkwell/shared/modules/storyboard';

const temporary = mkdtempSync(join(tmpdir(), 'inkwell-qa-sb1b-http-'));
let app: typeof import('../src/index.js')['app'];
let database: typeof import('../src/db.js')['db'];
let saveState: typeof import('../src/collab.js')['saveState'];

let ownerCookie = '';
let editorCookie = '';
let editorId = '';
let viewerCookie = '';
let commenterCookie = '';
let outsiderCookie = '';
let projectId = '';
let docAId = '';
let docBId = '';
let notesDocId = '';
let otherProjectId = '';
let otherProjectDocId = '';

const json = (body: unknown, cookie = ownerCookie, extraHeaders: Record<string, string> = {}) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...extraHeaders },
  body: JSON.stringify(body),
});

async function makePng(color: string, width = 24, height = 16) {
  return sharp({ create: { width, height, channels: 3, background: color } }).png().toBuffer();
}

async function uploadMedia(proj: string, doc: string, color: string, cookie = ownerCookie, idem?: string) {
  const bytes = await makePng(color);
  const form = new FormData();
  form.set('docId', doc);
  form.set('file', new File([new Uint8Array(bytes)], `${color}.png`, { type: 'image/png' }));
  const headers: Record<string, string> = { Cookie: cookie };
  if (idem !== undefined) headers['Idempotency-Key'] = idem;
  return app.request(`/api/projects/${proj}/production-media`, { method: 'POST', headers, body: form });
}

beforeAll(async () => {
  vi.stubEnv('DATA_DIR', temporary);
  vi.stubEnv('DB_FILE', join(temporary, 'qa-sb1b.sqlite'));
  vi.stubEnv('BACKUP_ENABLED', '0');
  ({ app } = await import('../src/index.js'));
  ({ db: database } = await import('../src/db.js'));
  ({ saveState } = await import('../src/collab.js'));

  const setup = await app.request('/api/setup', json({ name: 'Owner', email: 'owner@sb1b.test', password: 'password1234' }, ''));
  expect(setup.status).toBe(200);
  ownerCookie = setup.headers.get('set-cookie')!.split(';')[0];

  const makeUser = async (name: string, email: string) => {
    const res = await app.request('/api/auth/signup', json({ name, email, password: 'password1234' }, ''));
    expect(res.status).toBe(200);
    const cookie = res.headers.get('set-cookie')!.split(';')[0];
    const id = ((await res.json()) as { user: { id: string } }).user.id;
    return { cookie, id };
  };

  const ed = await makeUser('Editor', 'editor@sb1b.test');
  editorCookie = ed.cookie;
  editorId = ed.id;
  const vw = await makeUser('Viewer', 'viewer@sb1b.test');
  viewerCookie = vw.cookie;
  const cm = await makeUser('Commenter', 'commenter@sb1b.test');
  commenterCookie = cm.cookie;
  const out = await makeUser('Outsider', 'outsider@sb1b.test');
  outsiderCookie = out.cookie;

  const p1Res = await app.request('/api/projects', json({ name: 'SB1B Primary' }));
  const p1 = (await p1Res.json()) as { project: { id: string; documents: { id: string; kind: string }[] } };
  projectId = p1.project.id;
  docAId = p1.project.documents.find(d => d.kind === 'script')!.id;

  const docBRes = await app.request(`/api/projects/${projectId}/docs`, json({ name: 'Script B', kind: 'script' }));
  docBId = ((await docBRes.json()) as { document: { id: string } }).document.id;

  const notesRes = await app.request(`/api/projects/${projectId}/docs`, json({ name: 'Notes', kind: 'notes' }));
  notesDocId = ((await notesRes.json()) as { document: { id: string } }).document.id;

  database.prepare('INSERT INTO project_members (project_id, user_id, role, added_at) VALUES (?, ?, ?, ?)').run(projectId, editorId, 'editor', Date.now());
  database.prepare('INSERT INTO project_members (project_id, user_id, role, added_at) VALUES (?, ?, ?, ?)').run(projectId, vw.id, 'viewer', Date.now());
  database.prepare('INSERT INTO project_members (project_id, user_id, role, added_at) VALUES (?, ?, ?, ?)').run(projectId, cm.id, 'commenter', Date.now());

  const p2Res = await app.request('/api/projects', json({ name: 'SB1B Other Project' }));
  const p2 = (await p2Res.json()) as { project: { id: string; documents: { id: string; kind: string }[] } };
  otherProjectId = p2.project.id;
  otherProjectDocId = p2.project.documents.find(d => d.kind === 'script')!.id;
});

afterAll(() => {
  database?.close();
  vi.unstubAllEnvs();
  rmSync(temporary, { recursive: true, force: true });
});

describe('SB11 & SB12: Storyboard sharing isolation, immediate revocation, and role access', () => {
  test('storyboard share exposes only live active frame images and blocks omitted/cut/deleted/other-script/shot-ref/replaced assets', async () => {
    const scriptA = parseFountain(
      'INT. ACTIVE SCENE - DAY\n\nSECRET DIALOGUE ALPHA.\n\n' +
      'INT. OMITTED SCENE - NIGHT\n\nSECRET OMITTED LINE.\n\n' +
      'EXT. CUT SCENE - DAWN\n\nSECRET CUT LINE.',
    );
    const initialSrcA = shotSources(scriptA);
    const headingsA = scriptA.blocks.filter(b => b.kind === 'line' && b.type === 'scene');
    expect(headingsA).toHaveLength(3);
    const lineIdsForScene = (sceneId: string) =>
      [...initialSrcA.printable.entries()].filter(([, info]) => info.sceneId === sceneId).map(([id]) => id);

    const scriptB = parseFountain('INT. OTHER SCRIPT - DAY\n\nOther script line.');
    const yScriptB = new Y.Doc();
    replaceScriptInYdoc(yScriptB, scriptB);
    saveState('doc:' + docBId, yScriptB);
    const srcB = shotSources(scriptB);
    const otherScriptLines = [...srcB.printable.keys()];

    const uploadAsset = async (doc: string, color: string, proj = projectId) => {
      const r = await uploadMedia(proj, doc, color);
      expect(r.status).toBe(201);
      return ((await r.json()) as { assetId: string }).assetId;
    };

    const liveFrameAsset = await uploadAsset(docAId, 'navy');
    const replacementAsset = await uploadAsset(docAId, 'gold');
    const shotRefAsset = await uploadAsset(docAId, 'crimson');
    const deletedFrameAsset = await uploadAsset(docAId, 'olive');
    const deletedShotFrameAsset = await uploadAsset(docAId, 'purple');
    const omittedSceneAsset = await uploadAsset(docAId, 'teal');
    const cutSceneAsset = await uploadAsset(docAId, 'coral');
    const otherScriptAsset = await uploadAsset(docBId, 'silver');
    const otherProjectAsset = await uploadAsset(otherProjectDocId, 'maroon', otherProjectId);

    const projDoc = new Y.Doc();
    const activeShot = anchorShot(projDoc, docAId, initialSrcA, [lineIdsForScene(headingsA[0].id)[1]], () => false, { title: 'Active Shot' });
    const deletedShot = anchorShot(projDoc, docAId, initialSrcA, [lineIdsForScene(headingsA[0].id)[1]], () => false, { title: 'Deleted Shot' });
    const omittedShot = anchorShot(projDoc, docAId, initialSrcA, [lineIdsForScene(headingsA[1].id)[1]], () => false, { title: 'Omitted Shot' });
    const cutShot = anchorShot(projDoc, docAId, initialSrcA, [lineIdsForScene(headingsA[2].id)[1]], () => false, { title: 'Cut Shot' });

    const refId = crypto.randomUUID();
    writeFields(projDoc, docAId, [
      ['shotImageFields', refId, 'exists', true],
      ['shotImageFields', refId, 'shotId', activeShot],
      ['shotImageFields', refId, 'assetId', shotRefAsset],
      ['shotImageFields', refId, 'position', 'a0'],
    ]);
    projDoc.getText('shotNotes:' + JSON.stringify([docAId, activeShot])).insert(0, 'TOP_SECRET_SHOT_NOTES');

    const shotB = anchorShot(projDoc, docBId, srcB, [otherScriptLines[1]], () => false, { title: 'Script B Shot' });
    createFrame(projDoc, docBId, shotB, { assetId: otherScriptAsset, caption: 'SCRIPT_B_PRIVATE_CAPTION' });

    setStoryboardTitle(projDoc, docAId, 'Isolated Board');
    const liveFrameId = createFrame(projDoc, docAId, activeShot, { assetId: liveFrameAsset, caption: 'Live caption', alt: 'Live alt' });
    const deletedFrameId = createFrame(projDoc, docAId, activeShot, { assetId: deletedFrameAsset, caption: 'DELETED_FRAME_CAP' });
    setFrameDeleted(projDoc, docAId, deletedFrameId, true);
    createFrame(projDoc, docAId, deletedShot, { assetId: deletedShotFrameAsset, caption: 'DELETED_SHOT_CAP' });
    createFrame(projDoc, docAId, omittedShot, { assetId: omittedSceneAsset, caption: 'OMITTED_SCENE_CAP' });
    createFrame(projDoc, docAId, cutShot, { assetId: cutSceneAsset, caption: 'CUT_SCENE_CAP' });

    writeFields(projDoc, docAId, [['shotFields', deletedShot, 'deleted', true]]);
    headingsA[1].omitted = true;
    headingsA[2].revLine = 'rev1:deleted';
    const yScriptA = new Y.Doc();
    replaceScriptInYdoc(yScriptA, scriptA);
    saveState('doc:' + docAId, yScriptA);
    saveState('project:' + projectId, projDoc);

    // Reject arbitrary resourceId, non-script docId, and foreign docId on storyboard share.
    expect((await app.request(`/api/projects/${projectId}/share-links`, json({ kind: 'storyboard', docId: docAId, resourceId: activeShot }))).status).toBe(404);
    expect((await app.request(`/api/projects/${projectId}/share-links`, json({ kind: 'storyboard', docId: notesDocId }))).status).toBe(404);
    expect((await app.request(`/api/projects/${projectId}/share-links`, json({ kind: 'storyboard', docId: otherProjectDocId }))).status).toBe(404);

    // Create valid storyboard share.
    const createRes = await app.request(`/api/projects/${projectId}/share-links`, json({ kind: 'storyboard', docId: docAId, label: 'Crew' }));
    expect(createRes.status).toBe(200);
    const token = ((await createRes.json()) as { link: { token: string } }).link.token;

    // Check public DTO.
    const pub = await app.request(`/api/public/share/${token}`);
    expect(pub.status).toBe(200);
    expect(pub.headers.get('cache-control')).toBe('no-store');
    expect(pub.headers.get('referrer-policy')).toBe('no-referrer');
    expect(pub.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    const bodyText = await pub.text();
    for (const secret of [
      'SECRET DIALOGUE ALPHA',
      'SECRET OMITTED LINE',
      'SECRET CUT LINE',
      'TOP_SECRET_SHOT_NOTES',
      'DELETED_FRAME_CAP',
      'DELETED_SHOT_CAP',
      'OMITTED_SCENE_CAP',
      'CUT_SCENE_CAP',
      'SCRIPT_B_PRIVATE_CAPTION',
      shotRefAsset,
      deletedFrameAsset,
      deletedShotFrameAsset,
      omittedSceneAsset,
      cutSceneAsset,
      otherScriptAsset,
      otherProjectAsset,
      liveFrameId,
      activeShot,
    ]) {
      expect(bodyText, `must not leak ${secret}`).not.toContain(secret);
    }

    for (const variant of ['thumb', 'full']) {
      const r = await app.request(`/api/public/share/${token}/media/${liveFrameAsset}?variant=${variant}`);
      expect(r.status).toBe(200);
      expect(r.headers.get('content-type')).toBe('image/webp');
      expect(r.headers.get('cache-control')).toBe('no-store');
      expect(r.headers.get('x-content-type-options')).toBe('nosniff');
      expect(r.headers.get('content-security-policy')).toContain('sandbox');
      expect(r.headers.get('referrer-policy')).toBe('no-referrer');
    }

    // Invalid variants or path traversal on public share media return 4xx, never 500.
    for (const badPath of [
      `/api/public/share/${token}/media/${liveFrameAsset}?variant=original`,
      `/api/public/share/${token}/media/${liveFrameAsset}?variant=../etc`,
      `/api/public/share/${token}/media/..%2F..%2Fetc%2Fpasswd`,
      `/api/public/share/${token}/media/not-a-uuid`,
    ]) {
      const r = await app.request(badPath);
      expect(r.status, badPath).toBeGreaterThanOrEqual(400);
      expect(r.status, badPath).toBeLessThan(500);
    }

    const unknownResp = await app.request(`/api/public/share/${token}/media/${crypto.randomUUID()}`);
    expect(unknownResp.status).toBe(404);
    const unknownBody = await unknownResp.text();

    for (const forbidden of [
      shotRefAsset,
      deletedFrameAsset,
      deletedShotFrameAsset,
      omittedSceneAsset,
      cutSceneAsset,
      otherScriptAsset,
      otherProjectAsset,
    ]) {
      const r = await app.request(`/api/public/share/${token}/media/${forbidden}`);
      expect(r.status, `asset ${forbidden} must be 404`).toBe(404);
      expect(await r.text()).toBe(unknownBody);
    }

    // Replace frame image live -> old asset immediately 404, new asset immediately 200.
    setFrameAsset(projDoc, docAId, liveFrameId, replacementAsset);
    saveState('project:' + projectId, projDoc);
    expect((await app.request(`/api/public/share/${token}/media/${liveFrameAsset}`)).status).toBe(404);
    expect((await app.request(`/api/public/share/${token}/media/${replacementAsset}`)).status).toBe(200);

    // Revoke share -> immediate 404 on JSON and media, indistinguishable from unknown and expired tokens.
    expect((await app.request(`/api/projects/${projectId}/share-links/${token}`, {
      method: 'DELETE',
      headers: { Cookie: ownerCookie },
    })).status).toBe(200);
    const revJson = await app.request(`/api/public/share/${token}`);
    const badJson = await app.request('/api/public/share/unknown-token-1234567890123');
    expect(revJson.status).toBe(404);
    expect(badJson.status).toBe(404);
    const badJsonText = await badJson.text();
    expect(await revJson.text()).toBe(badJsonText);
    expect((await app.request(`/api/public/share/${token}/media/${replacementAsset}`)).status).toBe(404);

    // Expired token -> identical 404 on JSON and media.
    const expRes = await app.request(`/api/projects/${projectId}/share-links`, json({ kind: 'storyboard', docId: docAId, expiresDays: 1 }));
    const expToken = ((await expRes.json()) as { link: { token: string } }).link.token;
    database.prepare('UPDATE share_links SET expires_at = ? WHERE token = ?').run(Date.now() - 1000, expToken);
    const expJson = await app.request(`/api/public/share/${expToken}`);
    expect(expJson.status).toBe(404);
    expect(await expJson.text()).toBe(badJsonText);
    expect((await app.request(`/api/public/share/${expToken}/media/${replacementAsset}`)).status).toBe(404);

    yScriptA.destroy();
    yScriptB.destroy();
    projDoc.destroy();
  });

  test('viewer, commenter, outsider, and downgraded editor restrictions on uploads, shares, media reads, and PDF', async () => {
    for (const cookie of [viewerCookie, commenterCookie, outsiderCookie]) {
      const up = await uploadMedia(projectId, docAId, 'blue', cookie);
      expect([403, 404]).toContain(up.status);
      const listShares = await app.request(`/api/projects/${projectId}/share-links`, { headers: { Cookie: cookie } });
      expect([403, 404]).toContain(listShares.status);
      const mkShare = await app.request(`/api/projects/${projectId}/share-links`, json({ kind: 'storyboard', docId: docAId }, cookie));
      expect([403, 404]).toContain(mkShare.status);
    }

    expect((await app.request(`/api/docs/${docAId}/storyboard/pdf`, { headers: { Cookie: viewerCookie } })).status).toBe(200);
    expect((await app.request(`/api/docs/${docAId}/storyboard/pdf`, { headers: { Cookie: commenterCookie } })).status).toBe(200);
    expect([403, 404]).toContain((await app.request(`/api/docs/${docAId}/storyboard/pdf`, { headers: { Cookie: outsiderCookie } })).status);
    expect((await app.request(`/api/docs/${docAId}/storyboard/pdf`)).status).toBe(401);

    const idem = crypto.randomUUID();
    const first = await uploadMedia(projectId, docAId, 'green', editorCookie, idem);
    expect(first.status).toBe(201);
    const firstAsset = ((await first.json()) as { assetId: string }).assetId;
    const retry = await uploadMedia(projectId, docAId, 'green', editorCookie, idem);
    expect(retry.status).toBe(201);
    expect(((await retry.json()) as { assetId: string }).assetId).toBe(firstAsset);

    expect((await app.request(`/api/projects/${projectId}/production-media/${firstAsset}`, { headers: { Cookie: viewerCookie } })).status).toBe(200);
    expect([403, 404]).toContain((await app.request(`/api/projects/${projectId}/production-media/${firstAsset}`, { headers: { Cookie: outsiderCookie } })).status);
    expect((await app.request(`/api/projects/${otherProjectId}/production-media/${firstAsset}`, { headers: { Cookie: ownerCookie } })).status).toBe(404);

    // Downgrade editor -> viewer: immediate 403 on new upload, idempotency retry, and share creation.
    const downgrade = await app.request(`/api/projects/${projectId}/members/${editorId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
      body: JSON.stringify({ role: 'viewer' }),
    });
    expect(downgrade.status).toBe(200);
    expect((await uploadMedia(projectId, docAId, 'yellow', editorCookie)).status).toBe(403);
    expect((await uploadMedia(projectId, docAId, 'green', editorCookie, idem)).status).toBe(403);
    expect((await app.request(`/api/projects/${projectId}/share-links`, json({ kind: 'storyboard', docId: docAId }, editorCookie))).status).toBe(403);

    expect((await app.request(`/api/projects/${projectId}/members/${editorId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
      body: JSON.stringify({ role: 'editor' }),
    })).status).toBe(200);
  });
});

describe('Malformed input returns 4xx and never 500', () => {
  test('storyboard PDF route rejects every malformed query parameter and invalid docId with 4xx', async () => {
    const cases = [
      `/api/docs/${docAId}/storyboard/pdf?layout=0`,
      `/api/docs/${docAId}/storyboard/pdf?layout=3`,
      `/api/docs/${docAId}/storyboard/pdf?layout=-2`,
      `/api/docs/${docAId}/storyboard/pdf?layout=abc`,
      `/api/docs/${docAId}/storyboard/pdf?paper=a3`,
      `/api/docs/${docAId}/storyboard/pdf?paper=`,
      `/api/docs/${notesDocId}/storyboard/pdf`,
      `/api/docs/nonexistent-doc-id/storyboard/pdf`,
    ];
    for (const url of cases) {
      const res = await app.request(url, { headers: { Cookie: ownerCookie } });
      expect(res.status, `${url} should be 4xx`).toBeGreaterThanOrEqual(400);
      expect(res.status, `${url} must not be 500`).toBeLessThan(500);
    }
  });

  test('production-media upload and read routes reject malformed payloads, headers, and traversal with 4xx', async () => {
    const endpoint = `/api/projects/${projectId}/production-media`;

    expect((await app.request(endpoint, json({ docId: docAId }))).status).toBe(400);
    expect((await app.request(endpoint, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'multipart/form-data; boundary=broken' },
      body: '--wrong\r\n',
    })).status).toBe(400);

    for (const badKey of ['', 'has space', '../traversal', 'a'.repeat(121)]) {
      const res = await uploadMedia(projectId, docAId, 'red', ownerCookie, badKey);
      expect(res.status, `bad key ${JSON.stringify(badKey)}`).toBe(400);
    }

    {
      const form = new FormData();
      form.set('file', new File([new Uint8Array(await makePng('red'))], 'a.png', { type: 'image/png' }));
      expect((await app.request(endpoint, { method: 'POST', headers: { Cookie: ownerCookie }, body: form })).status).toBe(400);
    }
    {
      const form = new FormData();
      form.set('docId', docAId);
      form.set('extra', '1');
      form.set('file', new File([new Uint8Array(await makePng('red'))], 'a.png', { type: 'image/png' }));
      expect((await app.request(endpoint, { method: 'POST', headers: { Cookie: ownerCookie }, body: form })).status).toBe(400);
    }
    expect((await uploadMedia(projectId, 'x'.repeat(121), 'red')).status).toBe(400);
    expect((await uploadMedia(projectId, notesDocId, 'red')).status).toBe(404);
    expect((await uploadMedia(projectId, otherProjectDocId, 'red')).status).toBe(404);

    {
      const form = new FormData();
      form.set('docId', docAId);
      form.set('file', new File([], 'empty.png', { type: 'image/png' }));
      expect((await app.request(endpoint, { method: 'POST', headers: { Cookie: ownerCookie }, body: form })).status).toBe(400);
    }
    {
      const form = new FormData();
      form.set('docId', docAId);
      form.set('file', new File([new Uint8Array(await makePng('red'))], 'fake.jpg', { type: 'image/jpeg' }));
      expect((await app.request(endpoint, { method: 'POST', headers: { Cookie: ownerCookie }, body: form })).status).toBe(415);
    }
    {
      const form = new FormData();
      form.set('docId', docAId);
      form.set('file', new File(['<html><script>alert(1)</script></html>'], 'xss.png', { type: 'image/png' }));
      expect((await app.request(endpoint, { method: 'POST', headers: { Cookie: ownerCookie }, body: form })).status).toBe(415);
    }
    {
      const png = await makePng('red');
      const acTL = Buffer.concat([Buffer.from([0, 0, 0, 8]), Buffer.from('acTL'), Buffer.alloc(12)]);
      const apng = Buffer.concat([png.subarray(0, 33), acTL, png.subarray(33)]);
      const form = new FormData();
      form.set('docId', docAId);
      form.set('file', new File([new Uint8Array(apng)], 'anim.png', { type: 'image/png' }));
      expect((await app.request(endpoint, { method: 'POST', headers: { Cookie: ownerCookie }, body: form })).status).toBe(422);
    }
    {
      const form = new FormData();
      form.set('docId', docAId);
      form.set('file', new File([new Uint8Array(await makePng('red'))], 'csrf.png', { type: 'image/png' }));
      const res = await app.request(endpoint, {
        method: 'POST',
        headers: { Cookie: ownerCookie, Origin: 'https://evil.example', Host: 'localhost:8882' },
        body: form,
      });
      expect(res.status).toBe(403);
    }
    for (const path of [
      `/api/projects/${projectId}/production-media/..%2F..%2Fetc%2Fpasswd`,
      `/api/projects/${projectId}/production-media/not-a-uuid`,
      `/api/projects/${projectId}/production-media/${crypto.randomUUID()}?variant=original`,
    ]) {
      const r = await app.request(path, { headers: { Cookie: ownerCookie } });
      expect(r.status).toBe(404);
    }
  });

  test('share-link creation rejects malformed JSON and invalid fields with 4xx and bounds label length', async () => {
    const endpoint = `/api/projects/${projectId}/share-links`;
    expect((await app.request(endpoint, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: '{bad json',
    })).status).toBe(400);
    expect((await app.request(endpoint, json([]))).status).toBe(400);

    for (const payload of [
      { kind: 'unknown', docId: docAId },
      { kind: 'storyboard', docId: docAId, expiresDays: 0 },
      { kind: 'storyboard', docId: docAId, expiresDays: -1 },
      { kind: 'storyboard', docId: docAId, expiresDays: 4000 },
      { kind: 'storyboard', docId: docAId, expiresDays: 'abc' },
      { kind: 'storyboard' },
    ]) {
      const r = await app.request(endpoint, json(payload));
      expect(r.status, JSON.stringify(payload)).toBeGreaterThanOrEqual(400);
      expect(r.status, JSON.stringify(payload)).toBeLessThan(500);
    }

    const longLabelRes = await app.request(endpoint, json({ kind: 'storyboard', docId: docAId, label: 'x'.repeat(200) }));
    expect(longLabelRes.status).toBe(200);
    const created = (await longLabelRes.json()) as { link: { token: string; label: string } };
    expect(created.link.label.length).toBeLessThanOrEqual(120);
    await app.request(`${endpoint}/${created.link.token}`, { method: 'DELETE', headers: { Cookie: ownerCookie } });
  });

  test('importing malformed storyboard JSON (bad version, missing shot list, bad mode) returns 4xx', async () => {
    const exp = await app.request(`/api/docs/${docAId}/export/json`, { headers: { Cookie: ownerCookie } });
    expect(exp.status).toBe(200);
    type StoryboardData = { version: number; sourceDocId?: string; records: { map: string; id: string; fields: [string, unknown][]; caption?: string }[] };
    const valid = await exp.json() as {
      document: {
        meta: {
          shotList?: unknown;
          storyboard?: StoryboardData;
          extensions?: { modules?: Record<string, { version: number; value: StoryboardData }> };
        };
      };
    };

    // Bad mode query -> 400.
    {
      const form = new FormData();
      form.set('file', new File([JSON.stringify(valid)], 'ok.json', { type: 'application/json' }));
      const r = await app.request(`/api/docs/${docAId}/import?mode=invalid`, { method: 'POST', headers: { Cookie: ownerCookie }, body: form });
      expect(r.status).toBe(400);
    }

    // Bad storyboard version -> 4xx.
    {
      const bad = structuredClone(valid);
      if (bad.document.meta.extensions?.modules?.['storyboard.entries']) {
        bad.document.meta.extensions.modules['storyboard.entries'] = { version: 99, value: { version: 99, records: [] } };
      }
      if (bad.document.meta.storyboard) bad.document.meta.storyboard.version = 99;
      const form = new FormData();
      form.set('file', new File([JSON.stringify(bad)], 'bad-ver.json', { type: 'application/json' }));
      const r = await app.request(`/api/projects/${projectId}/import`, { method: 'POST', headers: { Cookie: ownerCookie }, body: form });
      expect(r.status).toBeGreaterThanOrEqual(400);
      expect(r.status).toBeLessThan(500);
    }

    // Storyboard frames without shot-list.entries -> 422.
    {
      const noShots = structuredClone(valid);
      delete noShots.document.meta.shotList;
      if (noShots.document.meta.extensions?.modules) {
        delete noShots.document.meta.extensions.modules['shot-list.entries'];
      }
      const form = new FormData();
      form.set('file', new File([JSON.stringify(noShots)], 'no-shots.json', { type: 'application/json' }));
      const r = await app.request(`/api/docs/${docAId}/import?mode=merge`, { method: 'POST', headers: { Cookie: ownerCookie }, body: form });
      expect(r.status).toBe(422);
    }
  });

  test('in-place merge import with colliding 256-char max fractional positions returns 4xx and never 500', async () => {
    const exp = await app.request(`/api/docs/${docAId}/export/json`, { headers: { Cookie: ownerCookie } });
    expect(exp.status).toBe(200);
    type StoryboardData = { version: number; sourceDocId?: string; records: { map: string; id: string; fields: [string, unknown][]; caption?: string }[] };
    const colliding = await exp.json() as {
      document: {
        meta: {
          storyboard?: StoryboardData;
          extensions?: { modules?: Record<string, { version: number; value: StoryboardData }> };
        };
      };
    };

    const sb = colliding.document.meta.extensions?.modules?.['storyboard.entries']?.value ?? colliding.document.meta.storyboard;
    expect(sb).toBeDefined();
    const firstFrame = sb!.records.find(r => r.map === 'frameFields')!;
    const shotId = firstFrame.fields.find(([k]) => k === 'shotId')![1];
    const maxPos = 'z'.repeat(256);
    sb!.sourceDocId = crypto.randomUUID();
    sb!.records.push(
      { map: 'frameFields', id: crypto.randomUUID(), fields: [['exists', true], ['deleted', false], ['shotId', shotId], ['position', maxPos], ['assetId', null]] },
      { map: 'frameFields', id: crypto.randomUUID(), fields: [['exists', true], ['deleted', false], ['shotId', shotId], ['position', maxPos], ['assetId', null]] },
    );
    if (colliding.document.meta.storyboard) colliding.document.meta.storyboard = sb;
    if (colliding.document.meta.extensions?.modules?.['storyboard.entries']) {
      colliding.document.meta.extensions.modules['storyboard.entries'].value = sb!;
    }
    const form = new FormData();
    form.set('file', new File([JSON.stringify(colliding)], 'colliding-pos.json', { type: 'application/json' }));
    const r = await app.request(`/api/docs/${docAId}/import?mode=merge`, { method: 'POST', headers: { Cookie: ownerCookie }, body: form });
    expect(r.status, `colliding max-length positions on merge returned ${r.status}`).toBeGreaterThanOrEqual(400);
    expect(r.status, 'colliding max-length positions on merge must return 4xx and never 500').toBeLessThan(500);
  });
});
