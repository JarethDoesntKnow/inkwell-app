import { execFileSync } from 'node:child_process';
import { mkdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createShot, shotProject } from './fixtures/shots';

// qa-s3a: multi-script offline restore+merge+tab-reopen (S22, S24), round trips (S9),
// duplication & browser/server backups with image bytes (S10), CSV/PDF/ZIP sniffing (S11, S12).

const B_TEXT = 'INT. KITCHEN - NIGHT\n\nMaya grabs a red umbrella.\n\nEXT. YARD - DAY\n\nThe dog barks.';
const C_TEXT = 'INT. HARBOR - DAWN\n\nWaves slap the wooden pier.\n\nEXT. LIGHTHOUSE - DAY\n\nA foghorn sounds.';
const LOST = 'Your offline edits were not saved because this document was restored or reimported.';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const summary = (page: Page) => page.locator('.shot-summary:visible');

function socket(page: Page, projectId: string, offline: boolean) {
  return page.evaluate(({ id, offline }) => {
    type Transport = { disconnect(): void; connect(): Promise<void>; heldConnect?: () => Promise<void> };
    const globals = globalThis as unknown as {
      __inkConns: Map<string, { provider: { configuration: { websocketProvider: Transport } } }>;
    };
    const transport = globals.__inkConns.get('project:' + id)!.provider.configuration.websocketProvider;
    if (offline) {
      transport.heldConnect ??= transport.connect;
      transport.connect = async () => {};
      transport.disconnect();
    } else {
      if (transport.heldConnect) transport.connect = transport.heldConnect;
      delete transport.heldConnect;
      void transport.connect();
    }
  }, { id: projectId, offline });
}

async function cmd(page: Page, name: string) {
  await page.keyboard.press('Control+p');
  await page.getByRole('dialog').getByRole('combobox').or(page.getByRole('dialog').getByRole('textbox')).first().fill(name);
  await page.keyboard.press('Enter');
}

async function breakdownMode(page: Page) {
  const on = page.getByRole('button', { name: /Breakdown mode/ });
  await page.waitForTimeout(300);
  if (!(await on.isVisible())) await cmd(page, 'Toggle breakdown mode');
  await expect(on).toHaveCount(1);
}

const shotsCsv = async (page: Page, docId: string, recovery = true) => {
  const r = await page.request.get('/api/docs/' + docId + '/shot-list/csv' + (recovery ? '?recovery=true' : ''));
  await expect(r).toBeOK();
  return r.text();
};

test('S22/S24: 3 scripts, mixed offline restore (A) + merge (B), closed-tab reopen keeps C + Breakdown and announces drop', async ({ page, browser }, info) => {
  test.setTimeout(120_000);
  const { projectId, docId: aId } = await shotProject(page);
  await expect(await page.request.patch('/api/docs/' + aId, { data: { name: 'First' } })).toBeOK();
  const impB = await page.request.post('/api/projects/' + projectId + '/import', {
    multipart: { file: { name: 'Second.fountain', mimeType: 'text/plain', buffer: Buffer.from(B_TEXT) } },
  });
  await expect(impB).toBeOK();
  const bId = (await impB.json()).document.id as string;

  const impC = await page.request.post('/api/projects/' + projectId + '/import', {
    multipart: { file: { name: 'Third.fountain', mimeType: 'text/plain', buffer: Buffer.from(C_TEXT) } },
  });
  await expect(impC).toBeOK();
  const cId = (await impC.json()).document.id as string;

  // Script A: two shots online -> save backup A.
  await createShot(page, 'A master');
  await page.locator('.shot-inspector:visible').getByLabel('Notes', { exact: true }).fill('A saved note');
  await button(page, 'Go to script').click();
  await createShot(page, 'A insert', 'A car leaves');
  await expect(summary(page)).toContainText('Saved');
  const backupA = await (await page.request.get('/api/docs/' + aId + '/export/json')).body();
  const csvABefore = await shotsCsv(page, aId);

  // Script B: one shot online -> save backup B.
  await page.goto('/p/' + projectId + '/d/' + bId);
  await expect(page.locator('.pm-script:visible')).toContainText('red umbrella');
  await createShot(page, 'B master', 'red umbrella');
  await page.locator('.shot-inspector:visible').getByLabel('Notes', { exact: true }).fill('B saved note');
  await expect(summary(page)).toContainText('Saved');
  const backupB = await (await page.request.get('/api/docs/' + bId + '/export/json')).body();
  const csvBBefore = await shotsCsv(page, bId);

  // Script C: one shot online.
  await page.goto('/p/' + projectId + '/d/' + cId);
  await expect(page.locator('.pm-script:visible')).toContainText('wooden pier');
  await createShot(page, 'C master', 'wooden pier');
  await page.locator('.shot-inspector:visible').getByLabel('Notes', { exact: true }).fill('C initial note');
  await expect(summary(page)).toContainText('Saved');

  const peerContext = await browser.newContext({ storageState: await page.context().storageState() });
  try {
    const peer = await peerContext.newPage();
    // Visit A, B, C online first to warm IndexedDB and lazy chunks.
    await peer.goto('/p/' + projectId + '/d/' + aId);
    await button(peer, 'Shot list').click();
    await expect(summary(peer)).toContainText('Saved');
    await button(peer, 'Go to script').click();
    await button(peer, 'Create shot from selection').click();
    await expect(peer.getByRole('dialog', { name: 'Create shot from selection' })).toBeVisible();
    await peer.keyboard.press('Escape');

    await peer.goto('/p/' + projectId + '/d/' + bId);
    await expect(peer.locator('.pm-script:visible')).toContainText('red umbrella');
    await peer.goto('/p/' + projectId + '/d/' + cId);
    await expect(peer.locator('.pm-script:visible')).toContainText('wooden pier');
    await breakdownMode(peer);
    await cmd(peer, 'Open breakdown');
    await expect(peer.getByLabel('Notes for this scene')).toBeVisible({ timeout: 10_000 });
    await peer.getByRole('tab', { name: 'Third', exact: true }).click();
    await button(peer, 'Shot list').click();
    await expect(summary(peer)).toContainText('Saved');

    // Go offline on peer.
    await socket(peer, projectId, true);
    await peerContext.setOffline(true);
    await expect(summary(peer)).toContainText('Offline');

    // 1) Offline edits to Script C (must SURVIVE): edit shot title & notes, add new shot, add Breakdown scene note + manual element.
    await button(peer, '1-1 C master').click();
    await peer.locator('.shot-inspector:visible').getByLabel('Title', { exact: true }).fill('C offline title');
    await peer.locator('.shot-inspector:visible').getByLabel('Title', { exact: true }).press('Tab');
    await peer.locator('.shot-inspector:visible').getByLabel('Notes', { exact: true }).fill('C offline notes');
    await button(peer, 'Go to script').click();
    // builder: with breakdown mode on, the revealed shot line opens the tagger over the next lines;
    // wait for the reveal to finish and dismiss it, or clicking the next line races it (flaky before the main merge too).
    const tagger = peer.getByRole('dialog', { name: 'Breakdown tagger' });
    await expect(tagger).toBeVisible();
    await tagger.getByLabel('Element name').press('Escape');
    await expect(tagger).toHaveCount(0);
    await createShot(peer, 'C offline shot', 'foghorn sounds');
    await expect(summary(peer)).toContainText('2 shots');

    // Add Breakdown scene note and manual project element on Script C while offline.
    await button(peer, 'Go to script').click();
    await cmd(peer, 'Open breakdown');
    const sheetNote = peer.getByLabel('Notes for this scene').first();
    await expect(sheetNote).toBeVisible({ timeout: 10_000 });
    await sheetNote.fill('C offline breakdown note');
    const addInput = peer.getByLabel('Element to add to this scene').first();
    await addInput.fill('Storm lantern');
    await addInput.press('Enter');
    await expect(peer.getByText('Storm lantern').first()).toBeVisible();

    // 2) Offline edits to Script A (must be DROPPED on restore): edit title, delete insert, duplicate master.
    await peer.getByRole('treeitem', { name: /^First\b/ }).first().click();
    await peer.getByRole('tab', { name: 'Shot list: First', exact: true }).click();
    await button(peer, '1-1 A master').click();
    await peer.locator('.shot-inspector:visible').getByLabel('Title', { exact: true }).fill('Stale A title');
    await peer.locator('.shot-inspector:visible').getByLabel('Title', { exact: true }).press('Tab');
    await button(peer, 'Duplicate shot').click();
    await peer.getByRole('button', { name: /^\d+-\d+ A insert$/ }).click();
    await button(peer, 'Delete shot').click();

    // 3) Offline edits to Script B (must be DROPPED on merge): edit title & notes.
    await peer.getByRole('treeitem', { name: /^Second\b/ }).first().click();
    await button(peer, 'Shot list').click();
    await button(peer, '1-1 B master').click();
    await peer.locator('.shot-inspector:visible').getByLabel('Title', { exact: true }).fill('Stale B title');
    await peer.locator('.shot-inspector:visible').getByLabel('Title', { exact: true }).press('Tab');
    await peer.locator('.shot-inspector:visible').getByLabel('Notes', { exact: true }).fill('Stale B notes');

    // Give IndexedDB a moment to persist before closing the tab.
    await peer.waitForTimeout(500);
    await peer.close();

    // While peer is offline & closed: restore Script A (G0->G1) AND merge Script B (G1->G2)!
    const resA = await page.request.post('/api/docs/' + aId + '/import?mode=restore', {
      multipart: { file: { name: 'A.json', mimeType: 'application/json', buffer: backupA } },
    });
    await expect(resA).toBeOK();
    const resB = await page.request.post('/api/docs/' + bId + '/import?mode=merge', {
      multipart: { file: { name: 'B.json', mimeType: 'application/json', buffer: backupB } },
    });
    await expect(resB).toBeOK();

    // Reopen peer tab online on Script C!
    await peerContext.setOffline(false);
    const reopened = await peerContext.newPage();
    await reopened.goto('/p/' + projectId + '/d/' + cId);
    // Toast MUST announce dropped offline edits (A and B were dropped).
    await expect(reopened.getByText(LOST)).toBeVisible({ timeout: 20_000 });
    await expect(reopened.getByText('Saved & synced')).toBeVisible({ timeout: 20_000 });
    await button(reopened, 'Shot list').click();
    await expect(summary(reopened)).toContainText('Saved', { timeout: 20_000 });
    await expect(summary(reopened)).toContainText('2 shots');

    await reopened.screenshot({ path: info.outputPath('qa-s3a-multi-script.png'), fullPage: true });

    // S22: Restored/merged A and B must match server backups exactly (no resurrection or overwrite!).
    expect(await shotsCsv(page, aId)).toBe(csvABefore);
    expect(await shotsCsv(page, bId)).toBe(csvBBefore);

    // S24: Script C's offline shot edits, new shot, notes, Breakdown scene note, and element all survived!
    await expect.poll(() => shotsCsv(page, cId), { timeout: 15_000 }).toContain('C offline title');
    const csvC = await shotsCsv(page, cId);
    expect(csvC).toContain('C offline notes');
    expect(csvC).toContain('C offline shot');
    const sheetsC = await (await page.request.get('/api/docs/' + cId + '/breakdown/scenes.csv')).text();
    expect(sheetsC).toContain('C offline breakdown note');
    expect(sheetsC).toContain('Storm lantern');
  } finally {
    await peerContext.close();
  }
});

test('S9/S10/S11/S12: ZIP sniffing, PDF text+wrapping, duplication, server & browser backups with image bytes', async ({ page }, info) => {
  test.setTimeout(120_000);
  await page.clock.install();
  const { projectId, docId } = await shotProject(page);

  // Give script a long multi-word title via document rename for PDF wrapping check.
  const longTitle = 'Chronicles of the Extraordinary Midnight Cinematography Expedition Across Northernfjords';
  const renamed = await page.request.patch('/api/docs/' + docId, { data: { name: longTitle } });
  await expect(renamed).toBeOK();

  // Create shot 1 with specs, 0 minutes, formula title, notes, and uploaded PNG reference image.
  await createShot(page, '=SUM(A1:A2) Master');
  await page.locator('.shot-inspector').getByRole('combobox', { name: 'Size', exact: true }).selectOption('CU');
  await page.getByLabel('Lens (mm)', { exact: true }).fill('50');
  await page.getByLabel('Estimated minutes', { exact: true }).fill('0');
  await page.getByLabel('Notes', { exact: true }).fill('+CMD() continuity note');
  const pngBytes = await sharp({ create: { width: 32, height: 20, channels: 3, background: { r: 220, g: 40, b: 80 } } }).png().toBuffer();
  await page.getByLabel('Add reference image').setInputFiles({ name: 'frame.png', mimeType: 'image/png', buffer: pngBytes });
  await expect(page.locator('.shot-reference[src^="/api/"]')).toBeVisible();
  await page.getByLabel('Image description').fill('Crimson test frame');
  await expect(summary(page)).toContainText('Saved');

  const thumbSrc = (await page.getByAltText('Crimson test frame').getAttribute('src'))!;
  const fullAssetRes = await page.request.get(thumbSrc.replace('variant=thumb', 'variant=full'));
  await expect(fullAssetRes).toBeOK();
  const storedWebpBytes = await fullAssetRes.body();

  // Create shot 2 with unknown time (blank minutes) and shot 3 deleted into recovery.
  await button(page, 'Go to script').click();
  await createShot(page, 'Unknown time insert', 'A car leaves');
  await button(page, 'Go to script').click();
  await createShot(page, 'Recovered cutaway');
  await button(page, 'Delete shot').click();
  await expect(summary(page)).toContainText('Saved');

  await page.screenshot({ path: info.outputPath('qa-s3a-shot-list.png'), fullPage: true });

  // S11/S12: PDF full text extraction + CSV formula neutralization + 0 vs unknown time.
  const pdfRes = await page.request.get('/api/docs/' + docId + '/shot-list/pdf');
  await expect(pdfRes).toBeOK();
  const pdfText = execFileSync('pdftotext', ['-', '-'], { input: await pdfRes.body() }).toString('utf8');
  for (const word of longTitle.split(' ')) expect(pdfText).toContain(word);
  expect(pdfText).toContain('2 shots / 0 min / 1 unestimated');
  expect(pdfText).toContain('Unknown');
  expect(pdfText).toContain('50 mm');
  expect(pdfText).toContain('continuity note');

  const csvText = await shotsCsv(page, docId, false);
  expect(csvText).toContain("'=SUM(A1:A2) Master");
  expect(csvText).toContain("'+CMD() continuity note");

  // S9 + ZIP sniffing: export production package, re-import renamed "(1).zip" into a new project.
  const pkgRes = await page.request.get('/api/docs/' + docId + '/export/production-package');
  await expect(pkgRes).toBeOK();
  const pkgBytes = await pkgRes.body();

  const targetProjRes = await page.request.post('/api/projects', { data: { name: 'QA S3A Target' } });
  await expect(targetProjRes).toBeOK();
  const targetProjId = (await targetProjRes.json()).project.id as string;

  const renamedImp = await page.request.post('/api/projects/' + targetProjId + '/import', {
    multipart: { file: { name: 'Export (1).zip', mimeType: 'application/zip', buffer: pkgBytes } },
  });
  await expect(renamedImp).toBeOK();
  const importedDocId = (await renamedImp.json()).document.id as string;
  const importedCsv = await shotsCsv(page, importedDocId, true);
  expect(importedCsv).toContain('=SUM(A1:A2) Master');
  expect(importedCsv).toContain('Recovered cutaway');
  await page.goto('/p/' + targetProjId + '/d/' + importedDocId);
  await button(page, 'Shot list').click();
  await page.getByRole('button', { name: /1-1 =SUM/ }).click();
  const impSrc = (await page.getByAltText('Crimson test frame').getAttribute('src'))!;
  expect(impSrc).toContain('/api/projects/' + targetProjId + '/production-media/');
  expect(await (await page.request.get(impSrc.replace('variant=thumb', 'variant=full'))).body()).toEqual(storedWebpBytes);

  // ZIP sniffing & strict mode validation: non-package ZIP, corrupt ZIP, PNG-as-fountain, invalid mode.
  const nonPkgZip = Buffer.from(zipSync({ 'readme.txt': strToU8('not a package') }));
  const corruptZip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0xde, 0xad, 0xbe, 0xef]);
  for (const [name, buf] of [['plain.zip', nonPkgZip], ['broken.zip', corruptZip], ['disguised.fountain', pngBytes]] as const) {
    const r = await page.request.post('/api/docs/' + docId + '/import?mode=restore', {
      multipart: { file: { name, mimeType: 'application/octet-stream', buffer: buf } },
    });
    expect(r.status(), name + ' must be rejected with 422').toBe(422);
  }
  const badMode = await page.request.post('/api/docs/' + docId + '/import?mode=bogus', {
    multipart: { file: { name: 'ok.fountain', mimeType: 'text/plain', buffer: Buffer.from(B_TEXT) } },
  });
  expect(badMode.status()).toBe(400);

  // S10: Project duplication preserves shots + independent image bytes; public share link stays on source only.
  const shareRes = await page.request.post('/api/projects/' + projectId + '/share-links', {
    data: { kind: 'shot-list', docId, label: 'Source share' },
  });
  await expect(shareRes).toBeOK();
  const dupRes = await page.request.post('/api/projects/' + projectId + '/duplicate', { data: {} });
  await expect(dupRes).toBeOK();
  const dupProject = (await dupRes.json()).project;
  const dupShares = await (await page.request.get('/api/projects/' + dupProject.id + '/share-links')).json();
  expect(dupShares.links).toHaveLength(0);
  const dupDoc = dupProject.documents.find((d: { kind: string; name: string }) => d.kind === 'script' && d.name === longTitle);
  expect(await shotsCsv(page, dupDoc.id, true)).toContain('=SUM(A1:A2) Master');
  await page.goto('/p/' + dupProject.id + '/d/' + dupDoc.id);
  await button(page, 'Shot list').click();
  await page.getByRole('button', { name: /1-1 =SUM/ }).click();
  const dupImgSrc = (await page.getByAltText('Crimson test frame').getAttribute('src'))!;
  expect(dupImgSrc).toContain('/api/projects/' + dupProject.id + '/production-media/');
  expect(await (await page.request.get(dupImgSrc.replace('variant=thumb', 'variant=full'))).body()).toEqual(storedWebpBytes);

  // S10: Server export ZIP contains script JSON + media webp bytes.
  const accountExport = await page.request.get('/api/me/export');
  await expect(accountExport).toBeOK();
  const archive = unzipSync(new Uint8Array(await accountExport.body()));
  const archiveNames = Object.keys(archive);
  expect(archiveNames.some(n => n.endsWith('.webp') && Buffer.from(archive[n]).equals(storedWebpBytes))).toBe(true);
  expect(archiveNames.some(n => n.endsWith('.json') && strFromU8(archive[n]).includes('Crimson test frame'))).toBe(true);

  // S10: Browser local backup capture + restore with missing server media file restores exact image bytes.
  await page.goto('/p/' + projectId + '/d/' + docId);
  await button(page, 'Shot list').click();
  await page.clock.fastForward(301_000);
  await expect.poll(() => page.evaluate(({ id, b64 }) => new Promise<boolean>((resolve, reject) => {
    const req = indexedDB.open('inkwell-local-backups', 1);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const getAll = db.transaction('backups').objectStore('backups').getAll();
      getAll.onsuccess = () => {
        resolve(getAll.result.some(e => e.docId === id && e.script?.meta?.inkwellAssets?.['production-media.assets']?.assets?.some((a: { data: string }) => a.data === b64)));
        db.close();
      };
      getAll.onerror = () => reject(getAll.error);
    };
  }), { id: docId, b64: storedWebpBytes.toString('base64') }), { timeout: 15_000 }).toBe(true);

  // Modify notes and park the server media files to prove restore brings back image bytes from browser backup.
  await page.getByRole('button', { name: /1-1 =SUM/ }).click();
  await page.getByLabel('Notes', { exact: true }).fill('Post-backup overwrite');
  await expect(summary(page)).toContainText('Saved');
  const assetId = thumbSrc.split('/').at(-1)!.split('?')[0];
  const parked: [string, string][] = [];
  await mkdir(info.outputDir, { recursive: true });
  try {
    for (const suffix of ['.webp', '-thumb.webp']) {
      const srcPath = join(process.env.E2E_DATA!, 'production-media', assetId + suffix);
      const dstPath = info.outputPath(assetId + suffix);
      await rename(srcPath, dstPath);
      parked.push([srcPath, dstPath]);
    }
    expect((await page.request.get(thumbSrc)).status()).toBe(404);
    await page.getByRole('button', { name: 'Local backups on this device' }).click();
    await page.locator('.timeline-item').filter({ hasText: longTitle }).first().getByRole('button').first().click();
    await page.screenshot({ path: info.outputPath('qa-s3a-backups.png'), fullPage: true });
    await button(page, 'Restore').click();
    const restoring = page.waitForResponse(r => r.url().includes('/import?mode=restore') && r.request().method() === 'POST', { timeout: 15_000 });
    await page.getByRole('dialog').getByRole('button', { name: 'Restore', exact: true }).click();
    expect((await restoring).ok()).toBe(true);

    await page.goto('/p/' + projectId + '/d/' + docId);
    await button(page, 'Shot list').click();
    await page.getByRole('button', { name: /1-1 =SUM/ }).click();
    await expect(page.getByLabel('Notes', { exact: true })).toHaveValue('+CMD() continuity note');
    const restoredSrc = (await page.getByAltText('Crimson test frame').getAttribute('src'))!;
    expect(await (await page.request.get(restoredSrc.replace('variant=thumb', 'variant=full'))).body()).toEqual(storedWebpBytes);
  } finally {
    for (const [srcPath, dstPath] of parked) await rename(dstPath, srcPath).catch(() => {});
  }
});
