import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as Y from 'yjs';
import sharp from 'sharp';
import { strToU8, zipSync } from 'fflate';
import { replaceScriptInYdoc, ydocToScript } from '@inkwell/shared/kernel';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { anchorShot, shotSources, writeFields } from '@inkwell/shared/modules/shot-list';
import { createFrame, setFrameDeleted } from '@inkwell/shared/modules/storyboard';

const temporary = mkdtempSync(join(tmpdir(), 'inkwell-qa-sb2b-http-'));
let app: typeof import('../src/index.js')['app'];
let database: typeof import('../src/db.js')['db'];
let saveState: typeof import('../src/collab.js')['saveState'];
let readDoc: typeof import('../src/collab.js')['readDoc'];

let ownerCookie = '';
let editorCookie = '';
let viewerCookie = '';
let commenterCookie = '';
let outsiderCookie = '';
let projectId = '';
let otherProjectId = '';
let docAId = '';
let docBId = '';
let notesDocId = '';
let otherDocId = '';

const jsonReq = (body: unknown, cookie = ownerCookie) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
  body: JSON.stringify(body),
});

async function makePng(color: string, width = 24, height = 16) {
  return sharp({ create: { width, height, channels: 3, background: color } }).png().toBuffer();
}

async function uploadImage(proj: string, doc: string, color: string, cookie = ownerCookie, idem?: string) {
  const bytes = await makePng(color);
  const form = new FormData();
  form.set('docId', doc);
  form.set('file', new File([new Uint8Array(bytes)], `${color}.png`, { type: 'image/png' }));
  const headers: Record<string, string> = {};
  if (cookie) headers.Cookie = cookie;
  if (idem !== undefined) headers['Idempotency-Key'] = idem;
  return app.request(`/api/projects/${proj}/production-media`, { method: 'POST', headers, body: form });
}

function readSources(docId: string) {
  const d = readDoc('doc:' + docId);
  try { return shotSources(ydocToScript(d)); }
  finally { d.destroy(); }
}

beforeAll(async () => {
  vi.stubEnv('DATA_DIR', temporary);
  vi.stubEnv('DB_FILE', join(temporary, 'qa-sb2b.sqlite'));
  vi.stubEnv('BACKUP_ENABLED', '0');
  ({ app } = await import('../src/index.js'));
  ({ db: database } = await import('../src/db.js'));
  ({ saveState, readDoc } = await import('../src/collab.js'));

  const setup = await app.request('/api/setup', jsonReq({ name: 'Owner', email: 'owner@sb2b.test', password: 'password1234' }, ''));
  expect(setup.status).toBe(200);
  ownerCookie = setup.headers.get('set-cookie')!.split(';')[0];

  const makeUser = async (name: string, email: string) => {
    const res = await app.request('/api/auth/signup', jsonReq({ name, email, password: 'password1234' }, ''));
    expect(res.status).toBe(200);
    return res.headers.get('set-cookie')!.split(';')[0];
  };
  editorCookie = await makeUser('Editor', 'editor@sb2b.test');
  viewerCookie = await makeUser('Viewer', 'viewer@sb2b.test');
  commenterCookie = await makeUser('Commenter', 'commenter@sb2b.test');
  outsiderCookie = await makeUser('Outsider', 'outsider@sb2b.test');

  const p1 = (await (await app.request('/api/projects', jsonReq({ name: 'SB2B Main' }))).json()) as {
    project: { id: string; documents: { id: string; kind: string }[] };
  };
  projectId = p1.project.id;
  docAId = p1.project.documents.find(d => d.kind === 'script')!.id;

  docBId = ((await (await app.request(`/api/projects/${projectId}/docs`, jsonReq({ name: 'Script B', kind: 'script' }))).json()) as { document: { id: string } }).document.id;
  notesDocId = ((await (await app.request(`/api/projects/${projectId}/docs`, jsonReq({ name: 'Notes', kind: 'notes' }))).json()) as { document: { id: string } }).document.id;

  for (const [email, role] of [
    ['editor@sb2b.test', 'editor'],
    ['viewer@sb2b.test', 'viewer'],
    ['commenter@sb2b.test', 'commenter'],
  ] as const) {
    expect((await app.request(`/api/projects/${projectId}/members`, jsonReq({ email, role }))).status).toBe(200);
  }

  const p2 = (await (await app.request('/api/projects', jsonReq({ name: 'SB2B Other' }))).json()) as {
    project: { id: string; documents: { id: string; kind: string }[] };
  };
  otherProjectId = p2.project.id;
  otherDocId = p2.project.documents.find(d => d.kind === 'script')!.id;

  const baseScript = parseFountain('INT. STAGE - DAY\n\nHero enters.');
  for (const id of [docAId, docBId, otherDocId]) {
    const d = new Y.Doc();
    replaceScriptInYdoc(d, baseScript);
    saveState('doc:' + id, d);
    d.destroy();
  }
});

afterAll(() => {
  rmSync(temporary, { recursive: true, force: true });
});

describe('SB11 / SB12: HTTP roles, storyboard share isolation, and immediate revocation', () => {
  test('enforces role matrix across media upload/read, PDF export, and share management', async () => {
    const ownerUp = await uploadImage(projectId, docAId, 'red', ownerCookie);
    expect(ownerUp.status).toBe(201);
    const { assetId } = (await ownerUp.json()) as { assetId: string };

    expect((await uploadImage(projectId, docAId, 'green', editorCookie)).status).toBe(201);
    expect((await uploadImage(projectId, docAId, 'blue', viewerCookie)).status).toBe(403);
    expect((await uploadImage(projectId, docAId, 'blue', commenterCookie)).status).toBe(403);
    expect((await uploadImage(projectId, docAId, 'blue', outsiderCookie)).status).toBe(403);
    expect((await uploadImage(projectId, docAId, 'blue', '')).status).toBe(401);

    for (const cookie of [ownerCookie, editorCookie, viewerCookie, commenterCookie]) {
      expect((await app.request(`/api/projects/${projectId}/production-media/${assetId}`, { headers: { Cookie: cookie } })).status).toBe(200);
    }
    expect((await app.request(`/api/projects/${projectId}/production-media/${assetId}`, { headers: { Cookie: outsiderCookie } })).status).toBe(403);
    expect((await app.request(`/api/projects/${projectId}/production-media/${assetId}`)).status).toBe(401);

    expect((await app.request(`/api/docs/${docAId}/storyboard/pdf`, { headers: { Cookie: viewerCookie } })).status).toBe(200);
    expect((await app.request(`/api/docs/${docAId}/storyboard/pdf`, { headers: { Cookie: outsiderCookie } })).status).toBe(403);
    expect((await app.request(`/api/docs/${docAId}/storyboard/pdf`)).status).toBe(401);

    for (const cookie of [viewerCookie, commenterCookie, outsiderCookie]) {
      expect((await app.request(`/api/projects/${projectId}/share-links`, { headers: { Cookie: cookie } })).status).toBe(403);
      expect((await app.request(`/api/projects/${projectId}/share-links`, jsonReq({ kind: 'storyboard', docId: docAId }, cookie))).status).toBe(403);
    }
  });

  test('SB12: storyboard share exposes only its own live frame images and revokes future media requests immediately', async () => {
    const liveFrameAsset = ((await (await uploadImage(projectId, docAId, 'navy')).json()) as { assetId: string }).assetId;
    const deletedFrameAsset = ((await (await uploadImage(projectId, docAId, 'maroon')).json()) as { assetId: string }).assetId;
    const deletedShotFrameAsset = ((await (await uploadImage(projectId, docAId, 'olive')).json()) as { assetId: string }).assetId;
    const shotRefAsset = ((await (await uploadImage(projectId, docAId, 'teal')).json()) as { assetId: string }).assetId;
    const unreferencedAsset = ((await (await uploadImage(projectId, docAId, 'purple')).json()) as { assetId: string }).assetId;
    const scriptBFrameAsset = ((await (await uploadImage(projectId, docBId, 'orange')).json()) as { assetId: string }).assetId;
    const otherProjAsset = ((await (await uploadImage(otherProjectId, otherDocId, 'gray')).json()) as { assetId: string }).assetId;

    const sourceA = readSources(docAId);
    const sourceB = readSources(docBId);
    const linesA = [...sourceA.printable.keys()];
    const linesB = [...sourceB.printable.keys()];
    const projectDoc = readDoc('project:' + projectId);
    try {
      const liveShot = anchorShot(projectDoc, docAId, sourceA, linesA, () => false, { title: 'Live shot' });
      const deletedShot = anchorShot(projectDoc, docAId, sourceA, linesA, () => false, { title: 'Deleted shot' });
      const shotB = anchorShot(projectDoc, docBId, sourceB, linesB, () => false, { title: 'Script B shot' });

      const refId = crypto.randomUUID();
      writeFields(projectDoc, docAId, [
        ['shotImageFields', refId, 'exists', true],
        ['shotImageFields', refId, 'shotId', liveShot],
        ['shotImageFields', refId, 'position', 'a0'],
        ['shotImageFields', refId, 'assetId', shotRefAsset],
      ]);

      createFrame(projectDoc, docAId, liveShot, { assetId: liveFrameAsset, caption: 'Public caption', alt: 'Public alt' });
      const deletedFrame = createFrame(projectDoc, docAId, liveShot, { assetId: deletedFrameAsset, caption: 'Deleted frame' });
      setFrameDeleted(projectDoc, docAId, deletedFrame, true);
      createFrame(projectDoc, docAId, deletedShot, { assetId: deletedShotFrameAsset, caption: 'In deleted shot' });
      writeFields(projectDoc, docAId, [['shotFields', deletedShot, 'deleted', true]]);
      createFrame(projectDoc, docBId, shotB, { assetId: scriptBFrameAsset, caption: 'Script B frame' });
      saveState('project:' + projectId, projectDoc);
    } finally {
      projectDoc.destroy();
    }

    const createRes = await app.request(`/api/projects/${projectId}/share-links`, jsonReq({ kind: 'storyboard', docId: docAId, label: 'Client review' }));
    expect(createRes.status).toBe(200);
    const { link } = (await createRes.json()) as { link: { token: string } };

    const pubRes = await app.request(`/api/public/share/${link.token}`);
    expect(pubRes.status).toBe(200);
    expect(pubRes.headers.get('cache-control')).toContain('no-store');
    expect(pubRes.headers.get('x-robots-tag')).toContain('noindex');
    const pubBody = JSON.stringify(await pubRes.json());
    expect(pubBody).toContain('Public caption');
    expect(pubBody).toContain(liveFrameAsset);
    for (const forbidden of [deletedFrameAsset, deletedShotFrameAsset, shotRefAsset, unreferencedAsset, scriptBFrameAsset, otherProjAsset, 'Deleted frame', 'In deleted shot', 'Script B frame']) {
      expect(pubBody).not.toContain(forbidden);
    }

    const liveMedia = await app.request(`/api/public/share/${link.token}/media/${liveFrameAsset}?variant=full`);
    expect(liveMedia.status).toBe(200);
    expect(liveMedia.headers.get('cache-control')).toBe('no-store');
    expect(liveMedia.headers.get('x-content-type-options')).toBe('nosniff');
    expect(liveMedia.headers.get('content-security-policy')).toContain('sandbox');

    for (const asset of [deletedFrameAsset, deletedShotFrameAsset, shotRefAsset, unreferencedAsset, scriptBFrameAsset, otherProjAsset, 'not-a-uuid']) {
      const res = await app.request(`/api/public/share/${link.token}/media/${asset}`);
      expect(res.status, `expected 404 for ${asset}`).toBe(404);
    }
    expect((await app.request(`/api/public/share/${link.token}/media/${liveFrameAsset}?variant=evil`)).status).toBe(404);

    expect((await app.request(`/api/projects/${projectId}/share-links/${link.token}`, { method: 'DELETE', headers: { Cookie: ownerCookie } })).status).toBe(200);
    expect((await app.request(`/api/public/share/${link.token}`)).status).toBe(404);
    expect((await app.request(`/api/public/share/${link.token}/media/${liveFrameAsset}`)).status).toBe(404);
  });
});

describe('SB7: malformed input and position exhaustion always return 4xx, never 500', () => {
  test('production-media upload rejects malformed bodies, bad headers, spoofed MIME, corrupt/animated images with 4xx', async () => {
    const url = `/api/projects/${projectId}/production-media`;
    const cases: Array<[string, RequestInit]> = [
      ['json body', { method: 'POST', headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' }, body: '{}' }],
      ['corrupt multipart', { method: 'POST', headers: { Cookie: ownerCookie, 'Content-Type': 'multipart/form-data; boundary=broken' }, body: '--wrong' }],
      ['bad idempotency key', { method: 'POST', headers: { Cookie: ownerCookie, 'Idempotency-Key': 'bad key/../../' }, body: new FormData() }],
      ['empty multipart', { method: 'POST', headers: { Cookie: ownerCookie }, body: new FormData() }],
    ];
    for (const [label, init] of cases) {
      const res = await app.request(url, init);
      expect(res.status, `${label} returned ${res.status}`).toBeGreaterThanOrEqual(400);
      expect(res.status, `${label} returned ${res.status}`).toBeLessThan(500);
    }

    {
      const form = new FormData();
      form.set('docId', docAId);
      form.set('file', new File([], 'empty.png', { type: 'image/png' }));
      const res = await app.request(url, { method: 'POST', headers: { Cookie: ownerCookie }, body: form });
      expect(res.status).toBe(400);
    }
    expect((await uploadImage(projectId, notesDocId, 'red')).status).toBe(404);
    expect((await uploadImage(projectId, otherDocId, 'red')).status).toBe(404);

    {
      const form = new FormData();
      form.set('docId', docAId);
      form.set('file', new File(['<svg xmlns="http://www.w3.org/2000/svg"></svg>'], 'xss.svg', { type: 'image/svg+xml' }));
      expect((await app.request(url, { method: 'POST', headers: { Cookie: ownerCookie }, body: form })).status).toBe(415);
    }
    {
      const corruptPng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 1, 73, 72, 68, 82]);
      const form = new FormData();
      form.set('docId', docAId);
      form.set('file', new File([corruptPng], 'corrupt.png', { type: 'image/png' }));
      expect((await app.request(url, { method: 'POST', headers: { Cookie: ownerCookie }, body: form })).status).toBe(422);
    }
    {
      const png = await makePng('cyan');
      const actl = Buffer.from([0, 0, 0, 8, 0x61, 0x63, 0x54, 0x4c, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0]);
      const apng = Buffer.concat([png.subarray(0, 8), actl, png.subarray(8)]);
      const form = new FormData();
      form.set('docId', docAId);
      form.set('file', new File([new Uint8Array(apng)], 'anim.png', { type: 'image/png' }));
      expect((await app.request(url, { method: 'POST', headers: { Cookie: ownerCookie }, body: form })).status).toBe(422);
    }
  });

  test('PDF export, share links, and malformed production packages return 4xx, never 500', async () => {
    expect((await app.request(`/api/docs/${docAId}/storyboard/pdf?layout=3`, { headers: { Cookie: ownerCookie } })).status).toBe(400);
    expect((await app.request(`/api/docs/${docAId}/storyboard/pdf?paper=tabloid`, { headers: { Cookie: ownerCookie } })).status).toBe(400);
    expect((await app.request(`/api/docs/${notesDocId}/storyboard/pdf`, { headers: { Cookie: ownerCookie } })).status).toBe(404);

    for (const [label, init] of [
      ['bad json', { method: 'POST', headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' }, body: '{' }],
      ['array body', jsonReq([], ownerCookie)],
      ['unknown kind', jsonReq({ kind: 'bogus', docId: docAId }, ownerCookie)],
      ['extra resourceId', jsonReq({ kind: 'storyboard', docId: docAId, resourceId: 'extra' }, ownerCookie)],
      ['bad expiresDays', jsonReq({ kind: 'storyboard', docId: docAId, expiresDays: -1 }, ownerCookie)],
      ['notes docId', jsonReq({ kind: 'storyboard', docId: notesDocId }, ownerCookie)],
    ] as const) {
      const res = await app.request(`/api/projects/${projectId}/share-links`, init);
      expect(res.status, `${label} returned ${res.status}`).toBeGreaterThanOrEqual(400);
      expect(res.status, `${label} returned ${res.status}`).toBeLessThan(500);
    }

    const badZipNullAsset = zipSync({
      'manifest.json': strToU8(JSON.stringify({ version: 1, stores: { 'production-media.assets': { version: 1, assets: [null] } } })),
      'script.json': strToU8(JSON.stringify({ version: 1, meta: {}, blocks: [] })),
    }, { level: 0 });
    const badZipExtraFile = zipSync({
      'manifest.json': strToU8(JSON.stringify({ version: 1, stores: {} })),
      'script.json': strToU8(JSON.stringify({ version: 1, meta: {}, blocks: [] })),
      'media/11111111-1111-4111-8111-111111111111.webp': new Uint8Array([1, 2, 3]),
    }, { level: 0 });
    for (const [name, bytes] of [
      ['null-asset.inkwell-production.zip', badZipNullAsset],
      ['extra-file.inkwell-production.zip', badZipExtraFile],
      ['corrupt.inkwell-production.zip', new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 1, 2])],
    ] as const) {
      const form = new FormData();
      form.set('file', new File([new Uint8Array(bytes)], name, { type: 'application/zip' }));
      const res = await app.request(`/api/projects/${projectId}/import`, { method: 'POST', headers: { Cookie: ownerCookie }, body: form });
      expect(res.status, `${name} returned ${res.status}`).toBe(422);
    }
  });

  test('position exhaustion during merge import and invalid data during duplication return 422, never 500', async () => {
    const pRes = await app.request('/api/projects', jsonReq({ name: 'Position Exhaustion Test' }));
    const p = (await pRes.json()) as { project: { id: string; documents: { id: string; kind: string }[] } };
    const pid = p.project.id;
    const did = p.project.documents.find(d => d.kind === 'script')!.id;

    const script = parseFountain('INT. VAULT - NIGHT\n\nExhausted position.');
    const source = shotSources(script);
    const lines = [...source.printable.keys()];
    const sDoc = new Y.Doc();
    replaceScriptInYdoc(sDoc, script);
    saveState('doc:' + did, sDoc);
    sDoc.destroy();

    const maxPos = 'z'.repeat(256);
    const pDoc = readDoc('project:' + pid);
    try {
      const shotId = anchorShot(pDoc, did, source, lines, () => false, { title: 'Max shot' });
      const f = createFrame(pDoc, did, shotId, { caption: 'Max frame' });
      writeFields(pDoc, did, [['frameFields', f, 'position', maxPos]]);
      saveState('project:' + pid, pDoc);
    } finally {
      pDoc.destroy();
    }

    const expRes = await app.request(`/api/docs/${did}/export/json`, { headers: { Cookie: ownerCookie } });
    expect(expRes.status).toBe(200);
    const exported = (await expRes.json()) as {
      document: {
        meta: { extensions: { modules: { 'storyboard.entries': { value: { records: Array<{ map: string; id: string }> } } } } };
      };
    };
    const sb = exported.document.meta.extensions.modules['storyboard.entries'].value;
    for (const rec of sb.records) {
      if (rec.map === 'frameFields') rec.id = crypto.randomUUID();
    }
    const form = new FormData();
    form.set('file', new File([JSON.stringify(exported)], 'exhausted.inkwell.json', { type: 'application/json' }));
    const mergeRes = await app.request(`/api/docs/${did}/import?mode=merge`, {
      method: 'POST',
      headers: { Cookie: ownerCookie },
      body: form,
    });
    expect(mergeRes.status).toBe(422);

    const beforeCount = (database.prepare('SELECT count(*) AS n FROM projects').get() as { n: number }).n;
    const corruptDoc = readDoc('project:' + pid);
    try {
      corruptDoc.getMap('frameFields').set('bad-entry', { v: 'corrupt' });
      saveState('project:' + pid, corruptDoc);
    } finally {
      corruptDoc.destroy();
    }
    expect((await app.request(`/api/docs/${did}/storyboard/pdf`, { headers: { Cookie: ownerCookie } })).status).toBe(422);
    const dupRes = await app.request(`/api/projects/${pid}/duplicate`, jsonReq({ name: 'Should fail' }));
    expect(dupRes.status).toBe(422);
    const afterCount = (database.prepare('SELECT count(*) AS n FROM projects').get() as { n: number }).n;
    expect(afterCount).toBe(beforeCount);
  });
});
