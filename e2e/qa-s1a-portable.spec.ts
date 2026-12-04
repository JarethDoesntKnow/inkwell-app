import { test, expect, type Page } from '@playwright/test';
import { mkdir, rename } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { unzipSync, strFromU8 } from 'fflate';
import { createShot, shotProject } from './fixtures/shots';

const notes = 'Retained continuity: door, lamp, and cue.';
const alt = 'Blue reference frame';

async function preparedShot(page: Page) {
  const ids = await shotProject(page);
  await createShot(page, 'Travel master');
  await page.locator('.shot-inspector').getByRole('combobox', { name: 'Size', exact: true }).selectOption('CU');
  await page.getByLabel('Notes', { exact: true }).fill(notes);
  const buffer = await sharp({ create: { width: 29, height: 17, channels: 3, background: 'blue' } }).png().toBuffer();
  await page.getByLabel('Add reference image').setInputFiles({ name: 'qa-s1a.png', mimeType: 'image/png', buffer });
  await expect(page.locator('.shot-reference[src^="/api/"]')).toBeVisible();
  await page.getByLabel('Image description').fill(alt);
  await expect(page.locator('.shot-summary')).toContainText('Saved');
  const src = (await page.getByAltText(alt).getAttribute('src'))!;
  const asset = await page.request.get(src.replace('variant=thumb', 'variant=full'));
  await expect(asset).toBeOK();
  return { ...ids, bytes: await asset.body(), src };
}

async function openShot(page: Page, projectId: string, docId: string) {
  await page.goto('/p/' + projectId + '/d/' + docId);
  await page.getByRole('button', { name: 'Shot list', exact: true }).click();
  await page.getByRole('button', { name: '1-1 Travel master' }).click();
}

async function checkShot(page: Page, bytes: Buffer, projectId: string) {
  await expect(page.getByLabel('Notes', { exact: true })).toHaveValue(notes);
  await expect(page.locator('.shot-inspector').getByRole('combobox', { name: 'Size', exact: true })).toHaveValue('CU');
  const image = page.getByAltText(alt);
  await expect(image).toBeVisible();
  const src = (await image.getAttribute('src'))!;
  expect(src).toContain('/api/projects/' + projectId + '/production-media/');
  const asset = await page.request.get(src.replace('variant=thumb', 'variant=full'));
  await expect(asset).toBeOK();
  expect(await asset.body()).toEqual(bytes);
}

for (const [format, filename] of [['json', 'Copy.json'], ['fdx', 'Copy.fdx'], ['production-package', 'Copy.inkwell-production.zip']] as const) {
  test('S9 ' + format + ' preserves specs, recovery and exact image bytes on import', async ({ page }, info) => {
    const original = await preparedShot(page);
    await page.getByRole('button', { name: 'Go to script' }).click();
    await createShot(page, 'Recovery insert');
    await page.getByLabel('Notes', { exact: true }).fill('Retain this deleted insert.');
    await page.getByRole('button', { name: 'Delete shot' }).click();
    await expect(page.locator('.shot-summary')).toContainText('Saved');
    const response = await page.request.get('/api/docs/' + original.docId + '/export/' + format);
    await expect(response).toBeOK();
    const target = await page.request.post('/api/projects', { data: { name: 'QA portable ' + format } });
    await expect(target).toBeOK();
    const { project } = await target.json();
    const imported = await page.request.post('/api/projects/' + project.id + '/import', { multipart: {
      file: { name: filename, mimeType: 'application/octet-stream', buffer: await response.body() },
    } });
    await expect(imported).toBeOK();
    const { document } = await imported.json();
    await openShot(page, project.id, document.id);
    await checkShot(page, original.bytes, project.id);
    await expect(page.getByText('Last reviewed scene')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Removed from script' })).toBeVisible();
    await page.getByRole('button', { name: /Recovery insert/ }).click();
    await page.getByRole('button', { name: 'Restore shot' }).click();
    await expect(page.getByLabel('Notes', { exact: true })).toHaveValue('Retain this deleted insert.');
    await expect(page.locator('.shot-summary')).toContainText('2 shots');
    if (format === 'fdx') await page.screenshot({ path: info.outputPath('fdx-restored.png') });
  });
}

test('S10 project duplication owns its image bytes and leaves share links at the source', async ({ page }) => {
  const original = await preparedShot(page);
  const shared = await page.request.post('/api/projects/' + original.projectId + '/share-links', { data: { kind: 'shot-list', docId: original.docId } });
  await expect(shared).toBeOK();
  const duplicated = await page.request.post('/api/projects/' + original.projectId + '/duplicate', { data: {} });
  await expect(duplicated).toBeOK();
  const { project } = await duplicated.json();
  expect(await (await page.request.get('/api/projects/' + project.id + '/share-links')).json()).toEqual({ links: [] });
  const documents = await Promise.all(project.documents.map(async ({ id }: { id: string }) => {
    const csv = await page.request.get('/api/docs/' + id + '/shot-list/csv');
    return { id, hasShot: csv.ok() && (await csv.text()).includes('Travel master') };
  }));
  const copiedScript = documents.find(doc => doc.hasShot);
  expect(copiedScript).toBeDefined();
  await openShot(page, project.id, copiedScript!.id);
  await checkShot(page, original.bytes, project.id);
  const removed = await page.request.delete('/api/projects/' + original.projectId);
  await expect(removed).toBeOK();
  expect((await page.request.get(original.src)).status()).toBe(404);
  await checkShot(page, original.bytes, project.id);
});

test('S10 server backup archives contain the exact image and its manifest supports reconstructing a portable import', async ({ page }) => {
  const original = await preparedShot(page);
  const backup = await page.request.post('/api/admin/backups', { data: {} });
  await expect(backup).toBeOK();
  const { file } = await backup.json();
  const archive = await page.request.get('/api/admin/backups/' + encodeURIComponent(file));
  await expect(archive).toBeOK();
  const files = unzipSync(new Uint8Array(await archive.body()));
  const manifestPath = Object.keys(files).find(path => path.endsWith(original.projectId + '/media/manifest.json'))!;
  expect(manifestPath).toBeTruthy();
  const entries = JSON.parse(strFromU8(files[manifestPath]));
  expect(entries).toHaveLength(1);
  expect(Buffer.from(files[manifestPath.replace('media/manifest.json', entries[0].path)])).toEqual(original.bytes);
  const scriptPath = Object.keys(files).find(path => path.endsWith('-' + original.docId + '.json'))!;
  expect(scriptPath).toBeTruthy();
  const target = await page.request.post('/api/projects', { data: { name: 'QA server archive restore' } });
  const { project } = await target.json();
  const importJson = (buffer: Buffer) => page.request.post('/api/projects/' + project.id + '/import', { multipart: {
    file: { name: 'Archived.json', mimeType: 'application/json', buffer },
  } });
  const imported = await importJson(Buffer.from(files[scriptPath]));
  expect(imported.status(), await imported.text()).toBe(422);

  // Audit recoverability independently of the app's ability to import the extracted JSON directly.
  const archived = JSON.parse(strFromU8(files[scriptPath]));
  archived.document.meta.inkwellAssets = {
    'production-media.assets': {
      version: 1,
      assets: entries.map((entry: { assetId: string; mime: string; bytes: number; width: number; height: number; sha256: string; path: string }) => ({
        id: entry.assetId, mime: entry.mime, size: entry.bytes, width: entry.width, height: entry.height, sha256: entry.sha256,
        data: Buffer.from(files[manifestPath.replace('media/manifest.json', entry.path)]).toString('base64'),
      })),
    },
  };
  const reconstructed = await importJson(Buffer.from(JSON.stringify(archived)));
  await expect(reconstructed).toBeOK();
  const { document } = await reconstructed.json();
  await openShot(page, project.id, document.id);
  await checkShot(page, original.bytes, project.id);
});

for (const edit of ['script line', 'shot'] as const) {
  test('S10 browser backup restores media and isolates a reconnecting editor with an offline ' + edit, async ({ page, browser }, info) => {
    await page.clock.install();
    const original = await preparedShot(page);
    const renamed = await page.request.patch('/api/docs/' + original.docId, { data: { name: 'QA browser backup script' } });
    await expect(renamed).toBeOK();
    await openShot(page, original.projectId, original.docId);
    await page.clock.fastForward(301000);
    await expect.poll(() => page.evaluate(({ id, bytes }) => new Promise<boolean>((resolve, reject) => {
      const request = indexedDB.open('inkwell-local-backups', 1);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const entries = db.transaction('backups').objectStore('backups').getAll();
        entries.onsuccess = () => {
          resolve(entries.result.some(entry =>
            entry.docId === id && entry.docName === 'QA browser backup script' &&
            entry.script?.meta?.inkwellAssets?.['production-media.assets']?.assets?.some((asset: { data: string }) => asset.data === bytes)
          ));
          db.close();
        };
        entries.onerror = () => reject(entries.error);
      };
    }), { id: original.docId, bytes: original.bytes.toString('base64') })).toBe(true);
    const peer = await browser.newContext({ storageState: await page.context().storageState() });
    const parked: [source: string, destination: string][] = [];
    try {
      const remote = await peer.newPage();
      await openShot(remote, original.projectId, original.docId);
      await remote.getByRole('button', { name: 'Go to script' }).click();
      const draft = edit === 'shot' ? 'Offline extra shot' : 'OFFLINE DRAFT';
      const draftDialog = remote.getByRole('dialog', { name: 'Create shot from selection' });
      if (edit === 'shot') {
        await remote.getByRole('button', { name: 'Create shot from selection', exact: true }).click();
        await expect(draftDialog.getByRole('button', { name: 'Save shot' })).toBeEnabled();
      }
      await peer.setOffline(true);
      await expect.poll(() => remote.evaluate(() => navigator.onLine)).toBe(false);
      if (edit === 'shot') {
        await draftDialog.getByLabel('Title').fill(draft);
        await draftDialog.getByRole('button', { name: 'Save shot' }).click();
        await expect(remote.locator('.shot-summary')).toContainText('2 shots');
      } else {
        await remote.locator('.pm-script:visible .el').filter({ hasText: 'private action' }).press('End');
        await remote.keyboard.press('Enter');
        await remote.keyboard.insertText(draft);
        await expect(remote.locator('.pm-script:visible')).toContainText(draft);
      }
      const snapshot = () => page.request.get('/api/docs/' + original.docId + '/export/json');
      expect(await (await snapshot()).text()).not.toContain(draft);
      await page.getByLabel('Notes', { exact: true }).fill('Changed after capture.');
      await expect(page.locator('.shot-summary')).toContainText('Saved');
      // Simulate missing server bytes using only this run's disposable data directory.
      // builder: Accept only disposable QA data directories: test-results/<name>, /tmp/<name> or ~/.cache/inkwell-qa/tmp/<name>. Any other location is still refused.
      const dataDir = process.env.E2E_DATA!;
      const cacheRoot = join(homedir(), '.cache/inkwell-qa/tmp') + '/';
      expect(
        /^(?:test-results\/[\w-]+|\/tmp\/[\w-]+)$/.test(dataDir) ||
        (dataDir.startsWith(cacheRoot) && /^[\w-]+$/.test(dataDir.slice(cacheRoot.length))),
      ).toBe(true);
      const assetId = original.src.split('/').at(-1)!.split('?')[0];
      expect(assetId).toMatch(/^[0-9a-f-]{36}$/);
      await mkdir(info.outputDir, { recursive: true });
      for (const suffix of ['.webp', '-thumb.webp']) {
        const source = join(dataDir, 'production-media', assetId + suffix);
        const destination = info.outputPath(assetId + suffix);
        await rename(source, destination);
        parked.push([source, destination]);
      }
      expect((await page.request.get(original.src)).status()).toBe(404);
      await page.getByRole('button', { name: 'Local backups on this device' }).click();
      await page.locator('.timeline-item').filter({ hasText: 'QA browser backup script' }).getByRole('button', { name: /QA browser backup script/ }).first().click();
      await page.getByRole('button', { name: 'Restore', exact: true }).click();
      const restoring = page.waitForResponse(r => r.url().includes('/import?mode=restore') && r.request().method() === 'POST', { timeout: 15000 });
      await page.getByRole('dialog').getByRole('button', { name: 'Restore', exact: true }).click();
      const restored = await restoring;
      expect(restored.ok(), await restored.text()).toBe(true);
      await openShot(page, original.projectId, original.docId);
      await checkShot(page, original.bytes, original.projectId);
      await page.screenshot({ path: info.outputPath('browser-restored.png') });
      await peer.setOffline(false);
      if (edit === 'shot') await expect(remote.locator('.shot-summary')).toContainText('Saved', { timeout: 25000 });
      else await expect(remote.getByText('Saved & synced')).toBeVisible({ timeout: 25000 });
      const saved = await snapshot();
      expect(await saved.text()).not.toContain(draft);
    } finally {
      await peer.close();
      for (const [source, destination] of parked) await rename(destination, source);
    }
  });
}
