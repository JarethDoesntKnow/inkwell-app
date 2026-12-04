import { expect, test } from '@playwright/test';
import { createShot, shotProject } from './fixtures/shots';

test('S9 reimporting your own FDX preserves the existing shot on its source line', async ({ page }) => {
  const { docId } = await shotProject(page);
  await createShot(page, 'Initial title');
  const summary = page.locator('.shot-summary');
  await expect(summary).toContainText('Saved');
  const fdx = await page.request.get('/api/docs/' + docId + '/export/fdx');
  await expect(fdx).toBeOK();
  await page.locator('.shot-inspector').getByLabel('Title', { exact: true }).fill('Edited since export');
  await page.locator('.shot-inspector').getByLabel('Title', { exact: true }).press('Tab');
  await expect(summary).toContainText('Saved');
  const csvUrl = '/api/docs/' + docId + '/shot-list/csv';
  await expect.poll(async () => (await page.request.get(csvUrl)).text()).toContain('Edited since export');
  const current = await (await page.request.get(csvUrl)).text();
  const originalId = current.split('\r\n')[1].split(',')[0];
  const imported = await page.request.post('/api/docs/' + docId + '/import', { multipart: {
    file: { name: 'Coverage.fdx', mimeType: 'application/xml', buffer: await fdx.body() },
  } });
  await expect(imported).toBeOK();
  const recovery = await page.request.get(csvUrl + '?recovery=true');
  await expect(recovery).toBeOK();
  const withRecovery = await recovery.text();
  expect(withRecovery).toContain(originalId);
  expect(withRecovery).toContain('Edited since export');
  await expect.poll(async () => (await page.request.get(csvUrl)).text()).toContain(originalId);
});

test('S10 restoring a legacy JSON file without shot data keeps current shot data', async ({ page }) => {
  const { docId } = await shotProject(page);
  const endpoint = '/api/docs/' + docId;
  const old = await page.request.get(endpoint + '/export/json');
  await expect(old).toBeOK();
  const legacy = await old.json();
  // builder: An empty current export explicitly carries Shot List. Remove both encodings to model a legacy export.
  delete legacy.document.meta.extensions.modules['shot-list.entries'];
  delete legacy.document.meta.shotList;
  await createShot(page, 'Added after backup');
  await page.getByLabel('Notes', { exact: true }).fill('Current shot notes');
  await expect(page.locator('.shot-summary')).toContainText('Saved');
  const restored = await page.request.post(endpoint + '/import?mode=restore', { multipart: {
    file: { name: 'Legacy.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(legacy)) },
  } });
  await expect(restored).toBeOK();
  await expect.poll(async () => (await page.request.get(endpoint + '/shot-list/csv')).text()).toContain('Current shot notes');
});
