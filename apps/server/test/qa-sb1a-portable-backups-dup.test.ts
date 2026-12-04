import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { unzipSync, zipSync, strFromU8 } from 'fflate';
import { replaceScriptInYdoc, ydocToScript } from '@inkwell/shared/kernel';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { anchorShot, productionText, shotSources, writeFields } from '@inkwell/shared/modules/shot-list';
import {
  createFrame,
  moveFrame,
  projectStoryboard,
  setFrameDeleted,
  setStoryboardTitle,
} from '@inkwell/shared/modules/storyboard';

const temporary = mkdtempSync(join(tmpdir(), 'inkwell-qa-sb1a-server-'));
let app: typeof import('../src/index.js')['app'];
let database: typeof import('../src/db.js')['db'];
let readDoc: typeof import('../src/collab.js')['readDoc'];
let withDoc: typeof import('../src/collab.js')['withDoc'];

let ownerCookie = '';

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

const postJson = (body: unknown, cookie = ownerCookie) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
  body: JSON.stringify(body),
});

const getReq = (cookie = ownerCookie) => ({
  method: 'GET',
  headers: cookie ? { Cookie: cookie } : {},
});

const extractPdfText = (bytes: Uint8Array) =>
  execFileSync('pdftotext', ['-raw', '-', '-'], { input: Buffer.from(bytes), encoding: 'utf8' });

async function makePng(width: number, height: number, color: string): Promise<Uint8Array> {
  return new Uint8Array(await sharp({ create: { width, height, channels: 3, background: color } }).png().toBuffer());
}

async function uploadMedia(pid: string, bytes: Uint8Array, docId?: string) {
  const form = new FormData();
  if (docId) form.set('docId', docId);
  form.set('file', new File([new Uint8Array(bytes)], 'frame.png', { type: 'image/png' }));
  const res = await app.request(`/api/projects/${pid}/production-media`, {
    method: 'POST',
    headers: { Cookie: ownerCookie },
    body: form,
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as { assetId: string; width: number; height: number };
  return { id: body.assetId, width: body.width, height: body.height };
}

async function fetchMediaBytes(pid: string, assetId: string): Promise<Uint8Array> {
  const res = await app.request(`/api/projects/${pid}/production-media/${assetId}`, getReq());
  expect(res.status).toBe(200);
  return new Uint8Array(await res.arrayBuffer());
}

async function createProjectWithScript(name: string) {
  const res = await app.request('/api/projects', postJson({ name }));
  expect(res.status).toBe(200);
  const body = (await res.json()) as { project: { id: string; documents: { id: string; kind: string }[] } };
  const pid = body.project.id;
  const scriptId = body.project.documents.find(d => d.kind === 'script')!.id;
  const script = parseFountain([
    'INT. LAB - DAY',
    '',
    'A glowing monitor hums.',
    '',
    'Maya leans closer.',
    '',
    'EXT. ROOFTOP - NIGHT',
    '',
    'Wind whips across the antennas.',
  ].join('\n'));
  await withDoc(`doc:${scriptId}`, null, y => replaceScriptInYdoc(y, script));
  const source = shotSources(script);
  const entries = [...source.printable.entries()];
  const scene1Lines = entries.filter(([, l]) => l.sceneId === source.scenes[0].id && l.type !== 'scene').map(([id]) => id);
  const scene2Lines = entries.filter(([, l]) => l.sceneId === source.scenes[1].id && l.type !== 'scene').map(([id]) => id);
  return { pid, scriptId, script, source, scene1Lines, scene2Lines };
}

function readBoard(pid: string, docId: string) {
  const sd = readDoc(`doc:${docId}`);
  const pd = readDoc(`project:${pid}`);
  try {
    return projectStoryboard(pd, docId, shotSources(ydocToScript(sd)));
  } finally {
    sd.destroy();
    pd.destroy();
  }
}

beforeAll(async () => {
  vi.stubEnv('DATA_DIR', temporary);
  vi.stubEnv('DB_FILE', join(temporary, 'qa-sb1a.sqlite'));
  vi.stubEnv('BACKUP_ENABLED', '0');
  ({ app } = await import('../src/index.js'));
  ({ db: database } = await import('../src/db.js'));
  ({ readDoc, withDoc } = await import('../src/collab.js'));

  const setup = await app.request('/api/setup', postJson({
    name: 'Admin',
    email: 'admin@qa-sb1a.test',
    password: 'Password123!',
  }, ''));
  expect(setup.status).toBe(200);
  ownerCookie = setup.headers.get('set-cookie')!.split(';')[0];
});

afterAll(() => {
  try { database?.close(); } catch {}
  rmSync(temporary, { recursive: true, force: true });
});

describe('qa-sb1a server: portable round-trips, backups, project duplication, PDF & share agreement', () => {
  test('SB8: JSON, FDX, and native production package round-trips preserve frames, captions, alt, deleted state, and exact image bytes (plus JSON/package merge idempotence & atomic 422)', async () => {
    const { pid, scriptId, source, scene1Lines, scene2Lines } = await createProjectWithScript('Roundtrip Source');
    const img1 = await uploadMedia(pid, await makePng(120, 60, '#d94040'), scriptId);
    const img2 = await uploadMedia(pid, await makePng(60, 120, '#3060d0'), scriptId);
    const img1StoredBytes = await fetchMediaBytes(pid, img1.id);
    const img2StoredBytes = await fetchMediaBytes(pid, img2.id);

    await withDoc(`project:${pid}`, null, y => {
      setStoryboardTitle(y, scriptId, 'Roundtrip Board');
      const s1 = anchorShot(y, scriptId, source, [scene1Lines[0]], () => false, { title: 'Opening Wide' });
      anchorShot(y, scriptId, source, [scene2Lines[0]], () => false, { title: 'Rooftop Empty' });
      createFrame(y, scriptId, s1, { assetId: img1.id, caption: 'Frame 1 caption 日本語', alt: 'Red landscape' });
      createFrame(y, scriptId, s1, { assetId: null, caption: 'Blank frame beat' });
      const delFrame = createFrame(y, scriptId, s1, { assetId: img2.id, caption: 'Deleted frame kept', alt: 'Blue portrait' });
      setFrameDeleted(y, scriptId, delFrame, true);
    });

    const target = await createProjectWithScript('Roundtrip Target');

    for (const fmt of [
      { route: 'json', ext: 'json', mime: 'application/json', checkSecondMerge: true },
      { route: 'fdx', ext: 'fdx', mime: 'application/xml', checkSecondMerge: false },
      { route: 'production-package', ext: 'inkwell-production.zip', mime: 'application/zip', checkSecondMerge: true },
    ] as const) {
      const expRes = await app.request(`/api/docs/${scriptId}/export/${fmt.route}`, getReq());
      expect(expRes.status).toBe(200);
      const bytes = new Uint8Array(await expRes.arrayBuffer());

      // 1. Import as a new script in another project
      const form = new FormData();
      form.set('file', new File([bytes], `board.${fmt.ext}`, { type: fmt.mime }));
      const impRes = await app.request(`/api/projects/${target.pid}/import`, {
        method: 'POST',
        headers: { Cookie: ownerCookie },
        body: form,
      });
      expect(impRes.status).toBe(200);
      const { document: newDoc } = (await impRes.json()) as { document: { id: string } };

      const board = readBoard(target.pid, newDoc.id);
      expect(board.title).toBe('Roundtrip Board');
      expect(board.groups.map(g => g.shot.title)).toEqual(['Opening Wide', 'Rooftop Empty']);
      expect(board.active.map(f => f.caption)).toEqual(['Frame 1 caption 日本語', 'Blank frame beat']);
      expect(board.active[0].alt).toBe('Red landscape');
      expect(board.recovery).toHaveLength(1);
      expect(board.recovery[0]).toMatchObject({ deleted: true, caption: 'Deleted frame kept', alt: 'Blue portrait' });

      const importedImg1 = board.active[0].assetId!;
      const importedImg2 = board.recovery[0].assetId!;
      expect(importedImg1).not.toBe(img1.id);
      expect(importedImg2).not.toBe(img2.id);
      expect(sha256(await fetchMediaBytes(target.pid, importedImg1))).toBe(sha256(img1StoredBytes));
      expect(sha256(await fetchMediaBytes(target.pid, importedImg2))).toBe(sha256(img2StoredBytes));

      if (fmt.checkSecondMerge) {
        // 2. Import into an existing blank script via in-place merge twice -> idempotent, preserves target edit!
        const blankRes = await app.request(`/api/projects/${target.pid}/docs`, postJson({ name: `MergeTarget-${fmt.route}`, kind: 'script' }));
        expect(blankRes.status).toBe(200);
        const blankId = ((await blankRes.json()) as { document: { id: string } }).document.id;

        const mForm1 = new FormData();
        mForm1.set('file', new File([bytes], `board.${fmt.ext}`, { type: fmt.mime }));
        const mImp1 = await app.request(`/api/docs/${blankId}/import?mode=merge`, {
          method: 'POST',
          headers: { Cookie: ownerCookie },
          body: mForm1,
        });
        expect(mImp1.status).toBe(200);
        const afterFirstMerge = readBoard(target.pid, blankId);
        expect(afterFirstMerge.active).toHaveLength(2);

        await withDoc(`project:${target.pid}`, null, y => {
          const t = productionText(y, 'frameCaption', blankId, afterFirstMerge.active[0].id)!;
          t.delete(0, t.length);
          t.insert(0, 'Target local edit');
        });

        const mForm2 = new FormData();
        mForm2.set('file', new File([bytes], `board.${fmt.ext}`, { type: fmt.mime }));
        const mImp2 = await app.request(`/api/docs/${blankId}/import?mode=merge`, {
          method: 'POST',
          headers: { Cookie: ownerCookie },
          body: mForm2,
        });
        expect(mImp2.status).toBe(200);
        const afterSecondMerge = readBoard(target.pid, blankId);
        expect(afterSecondMerge.active).toHaveLength(2);
        expect(afterSecondMerge.recovery).toHaveLength(1);
        expect(afterSecondMerge.active[0].caption).toBe('Target local edit');
      }
    }

    // Atomic 422 rejection: storyboard without shotList in JSON
    const expJson = await app.request(`/api/docs/${scriptId}/export/json`, getReq());
    const parsed = JSON.parse(await expJson.text());
    const metaObj = (parsed.document ?? parsed).meta;
    delete metaObj.shotList;
    delete metaObj.extensions?.modules?.['shot-list.entries'];
    const badForm = new FormData();
    badForm.set('file', new File([JSON.stringify(parsed)], 'broken.json', { type: 'application/json' }));
    const badRes = await app.request(`/api/projects/${target.pid}/import`, {
      method: 'POST',
      headers: { Cookie: ownerCookie },
      body: badForm,
    });
    expect(badRes.status).toBe(422);

    // Atomic 422 rejection: tampered media bytes in native package
    const expPkg = await app.request(`/api/docs/${scriptId}/export/production-package`, getReq());
    const unzipped = unzipSync(new Uint8Array(await expPkg.arrayBuffer()));
    const mediaKey = Object.keys(unzipped).find(k => k.startsWith('media/') && k.endsWith('.webp'))!;
    unzipped[mediaKey] = new Uint8Array([1, 2, 3, 4, 5]);
    const tamperedPkg = zipSync(unzipped);
    const badPkgForm = new FormData();
    badPkgForm.set('file', new File([new Uint8Array(tamperedPkg)], 'tampered.inkwell-production.zip', { type: 'application/zip' }));
    const badPkgRes = await app.request(`/api/projects/${target.pid}/import`, {
      method: 'POST',
      headers: { Cookie: ownerCookie },
      body: badPkgForm,
    });
    expect(badPkgRes.status).toBe(422);
  });

  test('SB8 BUG: re-importing an FDX file into the same script in merge mode detaches all active shots & frames into removed-source recovery', async () => {
    const src = await createProjectWithScript('FDX Merge Src');
    await withDoc(`project:${src.pid}`, null, y => {
      const s1 = anchorShot(y, src.scriptId, src.source, [src.scene1Lines[0]], () => false, { title: 'FDX Shot' });
      createFrame(y, src.scriptId, s1, { caption: 'FDX Frame 1' });
    });
    const expFdx = await app.request(`/api/docs/${src.scriptId}/export/fdx`, getReq());
    expect(expFdx.status).toBe(200);
    const fdxBytes = new Uint8Array(await expFdx.arrayBuffer());

    const dst = await createProjectWithScript('FDX Merge Dst');
    const f1 = new FormData();
    f1.set('file', new File([fdxBytes], 'board.fdx', { type: 'application/xml' }));
    expect((await app.request(`/api/docs/${dst.scriptId}/import?mode=merge`, {
      method: 'POST',
      headers: { Cookie: ownerCookie },
      body: f1,
    })).status).toBe(200);
    expect(readBoard(dst.pid, dst.scriptId).active).toHaveLength(1);

    // Second merge import of the exact same FDX must keep the shot and frame active (NOT detach into recovery)!
    const f2 = new FormData();
    f2.set('file', new File([fdxBytes], 'board.fdx', { type: 'application/xml' }));
    expect((await app.request(`/api/docs/${dst.scriptId}/import?mode=merge`, {
      method: 'POST',
      headers: { Cookie: ownerCookie },
      body: f2,
    })).status).toBe(200);

    const after = readBoard(dst.pid, dst.scriptId);
    expect(after.active).toHaveLength(1);
    expect(after.recovery).toHaveLength(0);
  });

  test('SB8 BUG: importing a file as a new script and then re-importing into that script in merge mode should be idempotent', async () => {
    const src = await createProjectWithScript('NewScript Provenance Src');
    await withDoc(`project:${src.pid}`, null, y => {
      const s1 = anchorShot(y, src.scriptId, src.source, [src.scene1Lines[0]], () => false, { title: 'Shot One' });
      createFrame(y, src.scriptId, s1, { caption: 'Frame One' });
    });
    const expRes = await app.request(`/api/docs/${src.scriptId}/export/json`, getReq());
    const jsonBytes = new Uint8Array(await expRes.arrayBuffer());

    const dst = await createProjectWithScript('NewScript Provenance Dst');
    const f1 = new FormData();
    f1.set('file', new File([jsonBytes], 'src.json', { type: 'application/json' }));
    const impNew = await app.request(`/api/projects/${dst.pid}/import`, {
      method: 'POST',
      headers: { Cookie: ownerCookie },
      body: f1,
    });
    expect(impNew.status).toBe(200);
    const { document: newDoc } = (await impNew.json()) as { document: { id: string } };
    expect(readBoard(dst.pid, newDoc.id).active).toHaveLength(1);

    const f2 = new FormData();
    f2.set('file', new File([jsonBytes], 'src.json', { type: 'application/json' }));
    const impAgain = await app.request(`/api/docs/${newDoc.id}/import?mode=merge`, {
      method: 'POST',
      headers: { Cookie: ownerCookie },
      body: f2,
    });
    expect(impAgain.status).toBe(200);
    expect(readBoard(dst.pid, newDoc.id).active).toHaveLength(1);
  });

  test('SB8: server backup archive includes storyboard data and exact WebP image bytes under media/', async () => {
    const { pid, scriptId, source, scene1Lines } = await createProjectWithScript('Backup Project');
    const img = await uploadMedia(pid, await makePng(80, 60, '#20aa60'), scriptId);
    const storedBytes = await fetchMediaBytes(pid, img.id);

    await withDoc(`project:${pid}`, null, y => {
      setStoryboardTitle(y, scriptId, 'Backup Board');
      const s1 = anchorShot(y, scriptId, source, [scene1Lines[0]], () => false, { title: 'Backup Shot' });
      createFrame(y, scriptId, s1, { assetId: img.id, caption: 'Backed up caption', alt: 'Green frame' });
    });

    const runRes = await app.request('/api/admin/backups', postJson({}));
    expect(runRes.status).toBe(200);
    const { file } = (await runRes.json()) as { file: string };
    expect(file).toBeTruthy();

    const dlRes = await app.request(`/api/admin/backups/${encodeURIComponent(file)}`, getReq());
    expect(dlRes.status).toBe(200);
    const zipEntries = unzipSync(new Uint8Array(await dlRes.arrayBuffer()));
    const paths = Object.keys(zipEntries);

    const mediaEntry = paths.find(p => p.endsWith(`/media/${img.id}.webp`));
    expect(mediaEntry).toBeTruthy();
    expect(sha256(zipEntries[mediaEntry!])).toBe(sha256(storedBytes));

    const projectPrefix = mediaEntry!.slice(0, mediaEntry!.indexOf('/media/'));
    const manifestEntry = `${projectPrefix}/media/manifest.json`;
    expect(zipEntries[manifestEntry]).toBeTruthy();
    const manifest = JSON.parse(strFromU8(zipEntries[manifestEntry])) as { assetId: string; sha256: string }[];
    expect(manifest.some(a => a.assetId === img.id && a.sha256 === sha256(storedBytes))).toBe(true);

    const backupMeta = JSON.parse(strFromU8(zipEntries['inkwell-backup.json'])) as { index: { project: string; kind: string; path: string }[] };
    const scriptIdx = backupMeta.index.find(i => i.project === 'Backup Project' && i.kind === 'script')!;
    const scriptJsonEntry = `${scriptIdx.path}.json`;
    expect(scriptJsonEntry).toBeTruthy();
    const scriptJson = JSON.parse(strFromU8(zipEntries[scriptJsonEntry!])) as {
      meta?: { storyboard?: { records?: { map: string; fields: [string, unknown][]; caption?: string }[] } };
    };
    const rawDoc = (scriptJson as Record<string, any>).document ?? scriptJson;
    const sbData = rawDoc?.meta?.storyboard ?? rawDoc?.meta?.extensions?.modules?.['storyboard.entries']?.value;
    const records = (sbData?.records ?? []) as { map: string; fields: [string, unknown][]; caption?: string }[];
    const boardRec = records.find(r => r.map === 'storyboardFields');
    expect(boardRec?.fields).toContainEqual(['title', 'Backup Board']);
    expect(records.some(r => r.map === 'frameFields' && r.caption === 'Backed up caption')).toBe(true);
  });

  test('SB8: project duplication preserves frames/recovery/deleted state and copies image bytes without copying share links', async () => {
    const { pid, scriptId, source, scene1Lines } = await createProjectWithScript('Dup Source');
    const img = await uploadMedia(pid, await makePng(90, 90, '#aa40cc'), scriptId);
    const storedBytes = await fetchMediaBytes(pid, img.id);

    await withDoc(`project:${pid}`, null, y => {
      setStoryboardTitle(y, scriptId, 'Dup Board');
      const s1 = anchorShot(y, scriptId, source, [scene1Lines[0]], () => false, { title: 'Active Shot' });
      const sDel = anchorShot(y, scriptId, source, [scene1Lines[1]], () => false, { title: 'Deleted Shot' });
      createFrame(y, scriptId, s1, { assetId: img.id, caption: 'Active frame', alt: 'Purple square' });
      const fDel = createFrame(y, scriptId, s1, { assetId: null, caption: 'Deleted frame' });
      setFrameDeleted(y, scriptId, fDel, true);
      createFrame(y, scriptId, sDel, { assetId: img.id, caption: 'Recovery shot frame' });
      writeFields(y, scriptId, [['shotFields', sDel, 'deleted', true]]);
    });

    const shareRes = await app.request(`/api/projects/${pid}/share-links`, postJson({ kind: 'storyboard', docId: scriptId, label: 'Client Review' }));
    expect(shareRes.status).toBe(200);

    const dupRes = await app.request(`/api/projects/${pid}/duplicate`, postJson({ name: 'Dup Copy' }));
    expect(dupRes.status).toBe(200);
    const { project: copy } = (await dupRes.json()) as { project: { id: string; documents: { id: string; kind: string }[] } };
    const copyScriptId = copy.documents.find(d => d.kind === 'script')!.id;

    const copyShares = await app.request(`/api/projects/${copy.id}/share-links`, getReq());
    expect(copyShares.status).toBe(200);
    expect(((await copyShares.json()) as { links: unknown[] }).links).toEqual([]);

    const board = readBoard(copy.id, copyScriptId);
    expect(board.title).toBe('Dup Board');
    expect(board.active).toHaveLength(1);
    expect(board.active[0]).toMatchObject({ caption: 'Active frame', alt: 'Purple square' });
    expect(board.recovery).toHaveLength(2);
    expect(board.recovery.some(f => f.caption === 'Deleted frame' && f.deleted)).toBe(true);
    expect(board.recovery.some(f => f.caption === 'Recovery shot frame' && f.ownerStatus === 'deleted-shot' && !f.deleted)).toBe(true);

    const copyAssetId = board.active[0].assetId!;
    expect(copyAssetId).not.toBe(img.id);
    expect(sha256(await fetchMediaBytes(copy.id, copyAssetId))).toBe(sha256(storedBytes));

    const delSrc = await app.request(`/api/projects/${pid}`, { method: 'DELETE', headers: { Cookie: ownerCookie } });
    expect(delSrc.status).toBe(200);
    expect(sha256(await fetchMediaBytes(copy.id, copyAssetId))).toBe(sha256(storedBytes));
  });

  test('SB8 / B73 BUG: project duplication remaps importedFrameIds so re-importing into duplicated script stays idempotent', async () => {
    const src = await createProjectWithScript('Import Origin');
    await withDoc(`project:${src.pid}`, null, y => {
      const s1 = anchorShot(y, src.scriptId, src.source, [src.scene1Lines[0]], () => false, { title: 'Origin Shot' });
      createFrame(y, src.scriptId, s1, { caption: 'Origin Frame' });
    });

    const expRes = await app.request(`/api/docs/${src.scriptId}/export/json`, getReq());
    const jsonBytes = new Uint8Array(await expRes.arrayBuffer());

    const projB = await createProjectWithScript('Target Project B');
    const form = new FormData();
    form.set('file', new File([jsonBytes], 'origin.json', { type: 'application/json' }));
    const imp1 = await app.request(`/api/docs/${projB.scriptId}/import?mode=merge`, {
      method: 'POST',
      headers: { Cookie: ownerCookie },
      body: form,
    });
    expect(imp1.status).toBe(200);
    expect(readBoard(projB.pid, projB.scriptId).active).toHaveLength(1);

    const dupRes = await app.request(`/api/projects/${projB.pid}/duplicate`, postJson({ name: 'Target Project C' }));
    expect(dupRes.status).toBe(200);
    const { project: projC } = (await dupRes.json()) as { project: { id: string; documents: { id: string; kind: string }[] } };
    const dupScriptId = projC.documents.find(d => d.kind === 'script')!.id;
    expect(readBoard(projC.id, dupScriptId).active).toHaveLength(1);

    const reForm = new FormData();
    reForm.set('file', new File([jsonBytes], 'origin.json', { type: 'application/json' }));
    const imp2 = await app.request(`/api/docs/${dupScriptId}/import?mode=merge`, {
      method: 'POST',
      headers: { Cookie: ownerCookie },
      body: reForm,
    });
    expect(imp2.status).toBe(200);
    expect(readBoard(projC.id, dupScriptId).active).toHaveLength(1);
  });

  test('SB3 & SB8 BUG: project duplication preserves frame order after single-user delete-middle + move', async () => {
    const { pid, scriptId, source, scene1Lines } = await createProjectWithScript('Order Dup Source');
    await withDoc(`project:${pid}`, null, y => {
      const s1 = anchorShot(y, scriptId, source, [scene1Lines[0]], () => false, { title: 'Order Shot' });
      createFrame(y, scriptId, s1, { caption: 'F1' });
      const f2 = createFrame(y, scriptId, s1, { caption: 'F2 deleted' });
      createFrame(y, scriptId, s1, { caption: 'F4' });
      setFrameDeleted(y, scriptId, f2, true);
      const f3 = createFrame(y, scriptId, s1, { caption: 'F3 moved middle' });
      const active = projectStoryboard(y, scriptId, source).groups[0].frames;
      moveFrame(y, scriptId, f3, s1, active[0].position, active[1].position);
    });

    const beforeOrder = readBoard(pid, scriptId).active.map(f => f.caption);
    expect(beforeOrder).toEqual(['F1', 'F3 moved middle', 'F4']);

    const dupRes = await app.request(`/api/projects/${pid}/duplicate`, postJson({ name: 'Order Dup Copy' }));
    expect(dupRes.status).toBe(200);
    const { project: copy } = (await dupRes.json()) as { project: { id: string; documents: { id: string; kind: string }[] } };
    const copyScriptId = copy.documents.find(d => d.kind === 'script')!.id;

    const afterOrder = readBoard(copy.id, copyScriptId).active.map(f => f.caption);
    expect(afterOrder).toEqual(beforeOrder);
  });

  test('SB8 BUG: project duplication should not silently drop storyboard data and leak old docId when a frame field is invalid', async () => {
    const { pid, scriptId, source, scene1Lines } = await createProjectWithScript('Corrupt Dup Source');
    await withDoc(`project:${pid}`, null, y => {
      const s1 = anchorShot(y, scriptId, source, [scene1Lines[0]], () => false, { title: 'Corrupt Shot' });
      const f1 = createFrame(y, scriptId, s1, { caption: 'Valid frame' });
      y.getMap('frameFields').set(`${scriptId}\0${f1}\0position`, 12345 as unknown as string);
    });

    const dupRes = await app.request(`/api/projects/${pid}/duplicate`, postJson({ name: 'Corrupt Dup Copy' }));
    if (dupRes.status === 200) {
      const { project: copy } = (await dupRes.json()) as { project: { id: string; documents: { id: string; kind: string }[] } };
      const copyProjDoc = readDoc(`project:${copy.id}`);
      try {
        const leakedKeys = [...copyProjDoc.getMap('frameFields').keys()].filter(k => k.startsWith(`${scriptId}\0`));
        expect(leakedKeys).toEqual([]);
      } finally {
        copyProjDoc.destroy();
      }
    } else {
      expect(dupRes.status).toBe(422);
    }
  });

  test('SB9: App projection, Public Share, and Server PDF agree on counts/order; missing image returns 422 in strict mode and a placeholder by default', async () => {
    const { pid, scriptId, source, scene1Lines, scene2Lines } = await createProjectWithScript('PDF Agreement');
    const img1 = await uploadMedia(pid, await makePng(160, 80, '#cc3333'), scriptId);
    const imgMissing = await uploadMedia(pid, await makePng(80, 80, '#3333cc'), scriptId);

    let f1 = '';
    let f2 = '';
    let f3 = '';
    await withDoc(`project:${pid}`, null, y => {
      setStoryboardTitle(y, scriptId, 'Agreement Board');
      const s1 = anchorShot(y, scriptId, source, [scene1Lines[0]], () => false, { title: 'Main Shot' });
      anchorShot(y, scriptId, source, [scene2Lines[0]], () => false, { title: 'Empty Coverage' });
      f1 = createFrame(y, scriptId, s1, { assetId: img1.id, caption: 'First active frame', alt: 'Red frame' });
      f2 = createFrame(y, scriptId, s1, { assetId: imgMissing.id, caption: 'Second frame missing disk file', alt: 'Missing disk image' });
      f3 = createFrame(y, scriptId, s1, { assetId: null, caption: 'Third blank frame' });
      const fDel = createFrame(y, scriptId, s1, { assetId: null, caption: 'Deleted recovery frame' });
      setFrameDeleted(y, scriptId, fDel, true);
    });

    unlinkSync(join(temporary, 'production-media', `${imgMissing.id}.webp`));

    const shareCreate = await app.request(`/api/projects/${pid}/share-links`, postJson({ kind: 'storyboard', docId: scriptId, label: 'Share Check' }));
    expect(shareCreate.status).toBe(200);
    const { link } = (await shareCreate.json()) as { link: { token: string } };
    const shareGet = await app.request(`/api/public/share/${link.token}`);
    expect(shareGet.status).toBe(200);
    const shareBody = (await shareGet.json()) as {
      data: {
        shotCount: number;
        frameCount: number;
        blankFrameCount: number;
        emptyShotCount: number;
        groups: { shotLabel: string; shotTitle: string; frames: { ordinal: number; caption: string; assetId: string | null }[] }[];
      };
    };

    const appBoard = readBoard(pid, scriptId);
    expect(shareBody.data.shotCount).toBe(2);
    expect(shareBody.data.frameCount).toBe(3);
    expect(shareBody.data.blankFrameCount).toBe(1);
    expect(shareBody.data.emptyShotCount).toBe(1);
    expect(shareBody.data.groups.flatMap(g => g.frames.map(f => f.caption))).toEqual(appBoard.active.map(f => f.caption));
    expect(shareBody.data.groups.flatMap(g => g.frames.map(f => f.ordinal))).toEqual([1, 2, 3]);

    // builder: Explicit strict mode retains the failure check. Default exports preserve missing images as placeholders.
    const pdfFail = await app.request(`/api/docs/${scriptId}/storyboard/pdf?layout=4&paper=a4&placeholders=false`, getReq());
    expect(pdfFail.status).toBe(422);

    const pdfOk = await app.request(`/api/docs/${scriptId}/storyboard/pdf?layout=4&paper=a4`, getReq());
    expect(pdfOk.status).toBe(200);
    const pdfText = extractPdfText(new Uint8Array(await pdfOk.arrayBuffer()));
    expect(pdfText).toContain('2 shots / 3 frames / 1 blank / 1 empty shot');
    expect(pdfText).toContain('Unavailable image (Missing disk image)');
    expect(pdfText).toContain('Blank frame');
    expect(pdfText).toContain('No frames yet');
    expect(pdfText).not.toContain('Deleted recovery frame');
    const idx1 = pdfText.indexOf(f1.slice(0, 8));
    const idx2 = pdfText.indexOf(f2.slice(0, 8));
    const idx3 = pdfText.indexOf(f3.slice(0, 8));
    expect(idx1).toBeGreaterThan(-1);
    expect(idx2).toBeGreaterThan(idx1);
    expect(idx3).toBeGreaterThan(idx2);
  });

  test('SB5 & SB9 BUG: server PDF with recovery=true should not double-count active shot or label deleted frame as Frame 0', async () => {
    const { pid, scriptId, source, scene1Lines, scene2Lines } = await createProjectWithScript('PDF Recovery Bug');
    await withDoc(`project:${pid}`, null, y => {
      const s1 = anchorShot(y, scriptId, source, [scene1Lines[0]], () => false, { title: 'Main Shot' });
      anchorShot(y, scriptId, source, [scene2Lines[0]], () => false, { title: 'Empty Coverage' });
      createFrame(y, scriptId, s1, { assetId: null, caption: 'Live frame' });
      const fDel = createFrame(y, scriptId, s1, { assetId: null, caption: 'Deleted frame' });
      setFrameDeleted(y, scriptId, fDel, true);
    });

    const pdfRec = await app.request(`/api/docs/${scriptId}/storyboard/pdf?layout=4&paper=a4&recovery=true`, getReq());
    expect(pdfRec.status).toBe(200);
    const recText = extractPdfText(new Uint8Array(await pdfRec.arrayBuffer()));
    expect(recText).not.toContain('Frame 0');
    expect(recText).toContain('Deleted frame');
    expect(recText).toContain('2 shots /');
  });
});
