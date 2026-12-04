import { execFileSync } from 'node:child_process';
import { mkdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';
import sharp from 'sharp';
import { createShot, shotProject } from './fixtures/shots';

// qa-s2a: shot duplication reorder collision, browser/server/account backups, project duplication
// with shared media + recovery, client-side PDF + Graph UI + consumer agreement, and FDX external edits.

const summary = (page: Page) => page.locator('.shot-summary:visible');

async function addImage(page: Page, color: string, alt: string) {
  const buffer = await sharp({ create: { width: 32, height: 20, channels: 3, background: color } }).png().toBuffer();
  await page.getByLabel('Add reference image').setInputFiles({ name: 'qa-s2a-' + color + '.png', mimeType: 'image/png', buffer });
  await expect(page.locator('.shot-reference[src^="/api/"]')).toBeVisible();
  await page.getByLabel('Image description').fill(alt);
  await expect(summary(page)).toContainText('Saved');
  const src = (await page.getByAltText(alt).getAttribute('src'))!;
  const res = await page.request.get(src.replace('variant=thumb', 'variant=full'));
  await expect(res).toBeOK();
  return { src, bytes: await res.body() };
}

test('S10/S6 duplicating a shot assigns a distinct position so neighboring shots can be reordered', async ({ page }, info) => {
  await shotProject(page);
  await createShot(page, 'Master');
  await expect(summary(page)).toContainText('Saved');
  await page.getByRole('button', { name: 'Duplicate shot', exact: true }).click();
  await expect(summary(page)).toContainText('2 shots');
  await expect(summary(page)).toContainText('Saved');
  await page.getByRole('button', { name: 'Go to script' }).click();
  await createShot(page, 'Insert');
  await expect(summary(page)).toContainText('3 shots');
  await expect(summary(page)).toContainText('Saved');

  // Reorder the third shot earlier (between the original and its duplicate).
  await page.getByRole('button', { name: 'Move earlier', exact: true }).click();
  await page.waitForTimeout(400);
  await page.screenshot({ path: info.outputPath('duplicate-reorder.png') });
  await expect(page.getByRole('alert'), 'reorder after duplicate must not fail with position collision').toHaveCount(0);
  const labels = await page.locator('.shot-list tbody tr th button').allTextContents();
  expect(labels[1]).toContain('Insert');
});

test('S10/S22 browser backup clears shots added after an empty capture, restores missing media bytes, and refreshes an online tab live', async ({ page, browser }, info) => {
  test.setTimeout(90_000);
  await page.clock.install();
  const { projectId, docId } = await shotProject(page);
  await page.request.patch('/api/docs/' + docId, { data: { name: 'QA-S2A Backup Script' } });
  await page.goto('/p/' + projectId + '/d/' + docId);
  await expect(page.locator('.pm-script:visible')).toContainText('private action');

  // Step 1: capture a browser backup while there are 0 shots.
  await expect(page.getByText('Saved & synced')).toBeVisible();
  await page.clock.fastForward(301_000);
  // builder: The backup may be captured during navigation, before the script's new name reaches the workspace.
  // Wait for the empty-shot snapshot and use its stored timeline label to select that same copy.
  let emptyBackupLabel: string | undefined;
  await expect.poll(async () => {
    emptyBackupLabel = await page.evaluate((id) => new Promise<string | undefined>((resolve) => {
      const req = indexedDB.open('inkwell-local-backups', 1);
      req.onsuccess = () => {
        const db = req.result;
        const all = db.transaction('backups').objectStore('backups').getAll();
        all.onsuccess = () => {
          const entry = all.result.find(e => e.docId === id && Array.isArray(e.script?.meta?.shotList?.records) && e.script.meta.shotList.records.length === 0);
          resolve(entry && `${entry.docName} · ${entry.projectName} ${new Date(entry.savedAt).toLocaleString()} · ${entry.words} words`);
          db.close();
        };
      };
    }), docId);
    return emptyBackupLabel;
  }).toBeTruthy();

  // Add a shot AFTER the 0-shot backup, then restore the 0-shot backup via Local Backups UI.
  await createShot(page, 'Added after empty backup');
  await expect(summary(page)).toContainText('1 shot' /* builder: fixed singular '1 shot' grammar */);
  await expect(summary(page)).toContainText('Saved');

  await page.getByRole('button', { name: 'Local backups on this device' }).click();
  await page.locator('.timeline-item').getByRole('button', { name: emptyBackupLabel!, exact: true }).click();
  await page.getByRole('button', { name: 'Restore', exact: true }).click();
  const restoringEmpty = page.waitForResponse(r => r.url().includes('/import?mode=restore') && r.request().method() === 'POST');
  await page.getByRole('dialog').getByRole('button', { name: 'Restore', exact: true }).click();
  expect((await restoringEmpty).ok()).toBe(true);

  const csvAfterEmpty = await (await page.request.get('/api/docs/' + docId + '/shot-list/csv?recovery=true')).text();
  expect(csvAfterEmpty, 'restoring a 0-shot browser backup clears shots added later').not.toContain('Added after empty backup');
  // Close the Local backups tab so it remounts with fresh entries in Step 2 (BackupsView only loads on mount).
  await page.getByRole('tab', { name: 'Local backups' }).locator('.tab-close').click();

  // Step 2: create a shot with image + notes, capture backup, delete media on disk, keep a live online tab watching.
  await page.goto('/p/' + projectId + '/d/' + docId);
  await expect(page.locator('.pm-script:visible')).toContainText('private action');
  await createShot(page, 'Backed up shot');
  await page.locator('.shot-inspector:visible').getByLabel('Notes', { exact: true }).fill('Backup notes preserved');
  const img = await addImage(page, 'green', 'Green frame');
  await page.clock.fastForward(600_000);
  await expect.poll(() => page.evaluate(({ id, b64 }) => new Promise<boolean>((resolve) => {
    const req = indexedDB.open('inkwell-local-backups', 1);
    req.onsuccess = () => {
      const db = req.result;
      const all = db.transaction('backups').objectStore('backups').getAll();
      all.onsuccess = () => {
        resolve(all.result.some(e => e.docId === id &&
          e.script?.meta?.inkwellAssets?.['production-media.assets']?.assets?.some((a: { data: string }) => a.data === b64)));
        db.close();
      };
    };
  }), { id: docId, b64: img.bytes.toString('base64') })).toBe(true);

  // Open a second online tab watching the Shot List.
  const watcher = await browser.newContext({ storageState: await page.context().storageState() });
  const parked: [string, string][] = [];
  try {
    const watcherPage = await watcher.newPage();
    await watcherPage.goto('/p/' + projectId + '/d/' + docId);
    await watcherPage.getByRole('button', { name: 'Shot list', exact: true }).click();
    await watcherPage.getByRole('button', { name: '1-1 Backed up shot' }).click();
    await expect(watcherPage.getByLabel('Notes', { exact: true })).toHaveValue('Backup notes preserved');

    // Mutate notes and remove image, and park server media files on disk.
    await page.locator('.shot-inspector:visible').getByLabel('Notes', { exact: true }).fill('Mutated after backup');
    await page.getByRole('button', { name: 'Remove image', exact: true }).click();
    await expect(summary(page)).toContainText('Saved');
    await expect(watcherPage.getByLabel('Notes', { exact: true })).toHaveValue('Mutated after backup');

    const assetId = img.src.split('/').at(-1)!.split('?')[0];
    await mkdir(info.outputDir, { recursive: true });
    for (const suffix of ['.webp', '-thumb.webp']) {
      const srcPath = join(process.env.E2E_DATA!, 'production-media', assetId + suffix);
      const dstPath = info.outputPath(assetId + suffix);
      await rename(srcPath, dstPath);
      parked.push([srcPath, dstPath]);
    }
    expect((await page.request.get(img.src)).status()).toBe(404);

    // Restore via Local Backups UI (Step 2 started from a fresh page.goto, so Local backups tab is not open yet).
    await page.getByRole('button', { name: 'Local backups on this device' }).click();
    await page.locator('.timeline-item').filter({ hasText: 'QA-S2A Backup Script' }).getByRole('button', { name: /QA-S2A Backup Script/ }).first().click();
    await page.getByRole('button', { name: 'Restore', exact: true }).click();
    const restoring = page.waitForResponse(r => r.url().includes('/import?mode=restore') && r.request().method() === 'POST');
    await page.getByRole('dialog').getByRole('button', { name: 'Restore', exact: true }).click();
    expect((await restoring).ok()).toBe(true);

    // Online watcher tab refreshes live via generation replacement without reloading.
    await expect(watcherPage.getByLabel('Notes', { exact: true })).toHaveValue('Backup notes preserved', { timeout: 15_000 });
    const restoredImg = watcherPage.getByAltText('Green frame');
    await expect(restoredImg).toBeVisible({ timeout: 15_000 });
    const restoredSrc = (await restoredImg.getAttribute('src'))!;
    expect(await (await watcherPage.request.get(restoredSrc.replace('variant=thumb', 'variant=full'))).body()).toEqual(img.bytes);
    await watcherPage.screenshot({ path: info.outputPath('watcher-after-browser-restore.png') });
  } finally {
    await watcher.close();
    for (const [srcPath, dstPath] of parked) await rename(dstPath, srcPath);
  }
});

test('S10 server backup, account export, and project duplication preserve shared media, recovery shots, and isolate share links', async ({ page }) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Shared image shot');
  const img = await addImage(page, 'purple', 'Purple ref');
  // Duplicate the shot so two shots share the same image asset, and add a deleted shot for recovery.
  await page.getByRole('button', { name: 'Duplicate shot', exact: true }).click();
  await expect(summary(page)).toContainText('2 shots');
  await page.getByRole('button', { name: 'Go to script' }).click();
  await createShot(page, 'Deleted recovery shot', 'A car leaves');
  await page.getByRole('button', { name: 'Delete shot', exact: true }).click();
  await expect(summary(page)).toContainText('Saved');

  const shareRes = await page.request.post('/api/projects/' + projectId + '/share-links', { data: { kind: 'shot-list', docId } });
  await expect(shareRes).toBeOK();

  // Check both admin server backup AND /api/me/export account ZIP.
  const adminRes = await page.request.post('/api/admin/backups', { data: {} });
  await expect(adminRes).toBeOK();
  const { file: backupFile } = await adminRes.json();
  const adminZip = unzipSync(new Uint8Array(await (await page.request.get('/api/admin/backups/' + encodeURIComponent(backupFile))).body()));
  const accountZip = unzipSync(new Uint8Array(await (await page.request.get('/api/me/export')).body()));

  for (const [label, zip] of [['admin backup', adminZip], ['account export', accountZip]] as const) {
    const manifestPath = Object.keys(zip).find(p => p.endsWith(projectId + '/media/manifest.json'))!;
    expect(manifestPath, label + ' has media manifest').toBeTruthy();
    const manifest = JSON.parse(strFromU8(zip[manifestPath]));
    expect(manifest, label + ' deduplicates shared asset').toHaveLength(1);
    const fullPath = manifestPath.replace('media/manifest.json', manifest[0].path);
    const thumbPath = manifestPath.replace('media/manifest.json', manifest[0].thumbnail);
    expect(Buffer.from(zip[fullPath]), label + ' exact full bytes').toEqual(img.bytes);
    expect(zip[thumbPath].length, label + ' has thumbnail bytes').toBeGreaterThan(0);
    const jsonPath = Object.keys(zip).find(p => p.endsWith('-' + docId + '.json'))!;
    const fdxPath = Object.keys(zip).find(p => p.endsWith('-' + docId + '.fdx'))!;
    expect(strFromU8(zip[jsonPath])).toContain('Shared image shot');
    expect(strFromU8(zip[fdxPath])).toContain('Shared image shot');
  }

  // Project duplication: fresh IDs, exact image bytes, deleted shot preserved in recovery, no share links copied.
  const dupRes = await page.request.post('/api/projects/' + projectId + '/duplicate', { data: {} });
  await expect(dupRes).toBeOK();
  const { project: copy } = await dupRes.json();
  expect(await (await page.request.get('/api/projects/' + copy.id + '/share-links')).json()).toEqual({ links: [] });
  let copyDocId = '';
  for (const d of copy.documents as { id: string }[]) {
    const r = await page.request.get('/api/docs/' + d.id + '/shot-list/csv?recovery=true');
    if (r.ok() && (await r.text()).includes('Shared image shot')) copyDocId = d.id;
  }
  expect(copyDocId).not.toBe('');
  const copyActiveCsv = await (await page.request.get('/api/docs/' + copyDocId + '/shot-list/csv')).text();
  const copyAllCsv = await (await page.request.get('/api/docs/' + copyDocId + '/shot-list/csv?recovery=true')).text();
  expect(copyActiveCsv).toContain('Shared image shot');
  expect(copyActiveCsv).toContain('Shared image shot (copy)');
  expect(copyActiveCsv).not.toContain('Deleted recovery shot');
  expect(copyAllCsv).toContain('Deleted recovery shot');

  // Delete original project and verify duplicate still serves images and exports JSON/FDX/package cleanly.
  await expect(await page.request.delete('/api/projects/' + projectId)).toBeOK();
  for (const fmt of ['json', 'fdx', 'production-package'] as const) {
    const exp = await page.request.get('/api/docs/' + copyDocId + '/export/' + fmt);
    expect(exp.ok(), 'duplicate export ' + fmt + ' after source deleted').toBe(true);
  }
  await page.goto('/p/' + copy.id + '/d/' + copyDocId);
  await page.getByRole('button', { name: 'Shot list', exact: true }).click();
  await page.getByRole('button', { name: /Shared image shot$/ }).first().click();
  const dupImg = page.getByAltText('Purple ref');
  await expect(dupImg).toBeVisible();
  const dupSrc = (await dupImg.getAttribute('src'))!;
  expect(dupSrc).toContain('/api/projects/' + copy.id + '/production-media/');
  expect(await (await page.request.get(dupSrc.replace('variant=thumb', 'variant=full'))).body()).toEqual(img.bytes);
});

test('S11/S12 client-side PDF download, server PDF, CSV, public share, and Graph UI agree on active, omitted, deleted, and 0-min shots', async ({ page }, info) => {
  const { projectId, docId } = await shotProject(page);
  // Shot 1: active, 0 estimated minutes, non-Latin + unsupported emoji in notes.
  await createShot(page, 'Zero active 東京');
  await page.locator('.shot-inspector:visible').getByLabel('Estimated minutes', { exact: true }).fill('0');
  await page.locator('.shot-inspector:visible').getByLabel('Estimated minutes', { exact: true }).press('Tab');
  await page.locator('.shot-inspector:visible').getByLabel('Notes', { exact: true }).fill('Кириллица Ελληνικά مرحبا 🎬');
  await expect(summary(page)).toContainText('Saved');

  // Shot 2: active, unknown estimate, in scene 2 (will omit scene 2 via script JSON).
  await page.getByRole('button', { name: 'Go to script' }).click();
  await createShot(page, 'Omitted scene shot', 'A car leaves');
  await expect(summary(page)).toContainText('Saved');

  // Shot 3: deleted shot in scene 1.
  await page.getByRole('button', { name: 'Go to script' }).click();
  await createShot(page, 'Deleted shot');
  await page.getByRole('button', { name: 'Delete shot', exact: true }).click();
  await expect(summary(page)).toContainText('Saved');

  // Omit scene 2 via scene menu / script structure: export JSON, set omitted=true on scene 2, restore in place.
  const exported = await (await page.request.get('/api/docs/' + docId + '/export/json')).json();
  const scene2 = exported.document.blocks.find((b: { type?: string; runs?: { text: string }[] }) =>
    b.type === 'scene' && b.runs?.some(r => r.text.includes('EXT. STREET')));
  scene2.omitted = true;
  const omitRes = await page.request.post('/api/docs/' + docId + '/import?mode=restore', { multipart: {
    file: { name: 'Omit.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(exported)) },
  } });
  expect(omitRes.ok(), await omitRes.text()).toBe(true);

  // Verify Shot List UI + client-side PDF download button.
  await page.goto('/p/' + projectId + '/d/' + docId);
  await page.getByRole('button', { name: 'Shot list', exact: true }).click();
  await expect(summary(page)).toContainText('0 min · 0 unestimated');
  const activeTable = page.locator('.shot-list tbody').first();
  const recoveryTable = page.locator('.shot-list tbody').nth(1);
  await expect(activeTable).toContainText('Zero active 東京');
  await expect(activeTable).not.toContainText('Omitted scene shot');
  await expect(activeTable).not.toContainText('Deleted shot');
  await expect(recoveryTable).toContainText('Omitted scene shot');
  await expect(recoveryTable).toContainText('Deleted shot');
  await page.screenshot({ path: info.outputPath('shot-list-active-and-recovery.png') });

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: /Export PDF/ }).click(),
  ]);
  const clientPdfPath = (await download.path())!;
  const clientPdfText = execFileSync('pdftotext', ['-raw', clientPdfPath, '-'], { encoding: 'utf8' });
  const serverPdfText = execFileSync('pdftotext', ['-raw', '-', '-'], {
    input: await (await page.request.get('/api/docs/' + docId + '/shot-list/pdf')).body(), encoding: 'utf8',
  });
  for (const [who, text] of [['client PDF', clientPdfText], ['server PDF', serverPdfText]] as const) {
    expect(text, who + ' has active shot').toContain('Zero active 東京');
    expect(text, who + ' keeps Cyrillic/Greek').toContain('Кириллица Ελληνικά');
    expect(text, who + ' replaces unsupported emoji explicitly').toContain('[U+1F3AC]');
    expect(text, who + ' warns about unsupported glyphs').toContain('Warning: Unsupported characters');
    expect(text, who + ' keeps 0 min distinct from unknown').toContain('0 min / 0 unestimated');
    expect(text, who + ' excludes omitted scene shot').not.toContain('Omitted scene shot');
    expect(text, who + ' excludes deleted shot').not.toContain('Deleted shot');
  }

  // Verify public share agrees.
  const shareRes = await page.request.post('/api/projects/' + projectId + '/share-links', { data: { kind: 'shot-list', docId } });
  const { link } = await shareRes.json();
  const pub = await (await page.request.get('/api/public/share/' + link.token)).json();
  expect(pub.data.shots.map((s: { title: string }) => s.title)).toEqual(['Zero active 東京']);
  expect(pub.data.minutes).toBe(0);
  expect(pub.data.unknown).toBe(0);

  // Verify Graph UI agrees: only active shot node appears, not omitted or deleted shots.
  await page.getByRole('button', { name: 'Graph view', exact: true }).click();
  await expect(page.locator('svg[role="group"]')).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('svg[role="group"]')).toContainText('Zero active 東京');
  await expect(page.locator('svg[role="group"]')).not.toContainText('Omitted scene shot');
  await expect(page.locator('svg[role="group"]')).not.toContainText('Deleted shot');
  await page.screenshot({ path: info.outputPath('graph-active-only.png') });
});

test('S1/S3/S9/S10 in-place FDX restore after external line edit preserves identity & image, and legacy JSON without shots leaves current shots alone', async ({ page }) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'FDX anchor');
  const img = await addImage(page, 'orange', 'Orange frame');
  const beforeCsv = await (await page.request.get('/api/docs/' + docId + '/shot-list/csv?recovery=true')).text();
  const shotId = beforeCsv.split('\n')[1].split(',')[0];

  // Export FDX and simulate an external text edit to the anchored line while keeping InkwellSourceId.
  const fdx = await (await page.request.get('/api/docs/' + docId + '/export/fdx')).text();
  expect(fdx).toContain('private action');
  const editedFdx = fdx.replace('private action', 'externally revised action');

  const reimport = await page.request.post('/api/docs/' + docId + '/import?mode=restore', { multipart: {
    file: { name: 'Revised.fdx', mimeType: 'application/xml', buffer: Buffer.from(editedFdx) },
  } });
  expect(reimport.ok(), await reimport.text()).toBe(true);

  const afterCsv = await (await page.request.get('/api/docs/' + docId + '/shot-list/csv?recovery=true')).text();
  const afterRow = afterCsv.split('\n')[1];
  expect(afterRow.startsWith(shotId + ','), 'FDX reimport keeps original shot ID').toBe(true);
  expect(afterRow, 'edited line flags the shot for review').toContain('line-edited');

  // Verify image bytes survived and inspector shows before/after review baseline.
  await page.goto('/p/' + projectId + '/d/' + docId);
  await page.getByRole('button', { name: 'Shot list', exact: true }).click();
  await page.getByRole('button', { name: '1-1 FDX anchor' }).click();
  const inspector = page.locator('.shot-inspector:visible');
  await expect(inspector.getByText('Last reviewed line')).toBeVisible();
  await expect(inspector.getByText(/private action/)).toBeVisible();
  await expect(inspector.getByText(/externally revised action/)).toBeVisible();
  const afterSrc = (await page.getByAltText('Orange frame').getAttribute('src'))!;
  expect(await (await page.request.get(afterSrc.replace('variant=thumb', 'variant=full'))).body()).toEqual(img.bytes);

  // Legacy JSON missing shot contribution leaves current shots untouched on both merge and restore (S10).
  const legacy = await (await page.request.get('/api/docs/' + docId + '/export/json')).json();
  delete legacy.document.meta.extensions;
  delete legacy.document.meta.shotList;
  delete legacy.document.meta.inkwellAssets;
  for (const mode of ['merge', 'restore'] as const) {
    const res = await page.request.post('/api/docs/' + docId + '/import?mode=' + mode, { multipart: {
      file: { name: 'Legacy.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(legacy)) },
    } });
    expect(res.ok(), await res.text()).toBe(true);
    const stillThere = await (await page.request.get('/api/docs/' + docId + '/shot-list/csv?recovery=true')).text();
    expect(stillThere, 'legacy ' + mode + ' keeps shot identity').toContain(shotId);
    expect(stillThere, 'legacy ' + mode + ' keeps shot title').toContain('FDX anchor');
  }
});
