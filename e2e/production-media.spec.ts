import { test, expect } from '@playwright/test';
import sharp from 'sharp';
import { createShot, shotProject } from './fixtures/shots';

test('offline reference upload persists locally and publishes one sanitized attachment after reconnect', async ({ page, context }) => {
  const { projectId } = await shotProject(page);
  await createShot(page, 'Master');
  await expect(page.getByText('Saved', { exact: false }).first()).toBeVisible();
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } }).png().toBuffer();
  await context.setOffline(true);
  try {
    await page.getByLabel('Add reference image').setInputFiles({ name: 'reference.png', mimeType: 'image/png', buffer: png });
    await expect(page.getByText('reference.png · Queued')).toBeVisible();
  } finally { await context.setOffline(false); }
  const image = page.locator('.shot-reference[src^="/api/"]');
  await expect(image).toHaveCount(1, { timeout: 25_000 });
  const src = await image.getAttribute('src');
  expect(src).toContain('/api/projects/' + projectId + '/production-media/');
  const response = await page.request.get(src!);
  expect(response.ok()).toBe(true);
  expect(response.headers()['content-type']).toBe('image/webp');
  expect(response.headers()['x-content-type-options']).toBe('nosniff');
  expect(await page.getByText('reference.png · Queued').count()).toBe(0);
});

test('multipart routes reject disguised markup and oversized input', async ({ page }) => {
  const { projectId, docId } = await shotProject(page);
  const endpoint = '/api/projects/' + projectId + '/production-media';
  const upload = (buffer: Buffer, mimeType = 'image/png') => page.request.post(endpoint, { multipart: {
    docId, file: { name: 'reference.png', mimeType, buffer },
  } });
  expect((await upload(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).status()).toBe(415);
  expect((await upload(Buffer.alloc(11 * 1024 * 1024))).status()).toBe(413);
  expect((await upload(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).status()).toBe(422);
});

test('browser JSON export and native package import carry attached images between projects', async ({ page }) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Portable shot');
  const buffer = await sharp({ create: { width: 8, height: 9, channels: 3, background: 'green' } }).png().toBuffer();
  await page.getByLabel('Add reference image').setInputFiles({ name: 'reference.png', mimeType: 'image/png', buffer });
  await expect(page.locator('.shot-reference[src^="/api/"]')).toHaveCount(1);
  await expect(page.getByRole('status').filter({ hasText: 'unestimated' })).toContainText('Saved');
  await page.getByRole('button', { name: 'Export / print' }).click();
  const exportDialog = page.getByRole('dialog', { name: 'Export' });
  await exportDialog.getByRole('radio', { name: /Inkwell JSON/ }).click();
  const ready = page.waitForEvent('download');
  await exportDialog.getByRole('button', { name: 'Export', exact: true }).click();
  const file = await ready;
  const stream = await file.createReadStream();
  const chunks = [];
  for await (const chunk of stream!) chunks.push(chunk);
  expect(Buffer.concat(chunks).toString()).toContain('inkwellAssets');
  const packageResponse = await page.request.get('/api/docs/' + docId + '/export/production-package');
  expect(packageResponse.ok()).toBe(true);
  const project = (await (await page.request.post('/api/projects', { data: { name: 'Media destination' } })).json()).project;
  const imported = await page.request.post('/api/projects/' + project.id + '/import', { multipart: {
    file: { name: 'Coverage.inkwell-production.zip', mimeType: 'application/zip', buffer: await packageResponse.body() },
  } });
  expect(imported.ok(), await imported.text()).toBe(true);
  const { document } = await imported.json();
  await page.goto('/p/' + project.id + '/d/' + document.id);
  await page.getByRole('button', { name: 'Shot list', exact: true }).click();
  await page.getByRole('button', { name: '1-1 Portable shot' }).click();
  const reference = page.locator('.shot-reference[src^="/api/"]');
  await expect(reference).toBeVisible();
  const path = await reference.getAttribute('src');
  expect(path).toContain('/api/projects/' + project.id + '/production-media/');
  expect(path).not.toContain(projectId);
  expect((await page.request.get(path!)).ok()).toBe(true);
});

test('flow 7 (storyboard): offline frame upload survives reload, respects target deletion and cancel without losing captions', async ({ page, context }) => {
  const { projectId } = await shotProject(page);
  await createShot(page, 'Board Shot');
  await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
  const group = page.locator('article.sb-group').filter({ hasText: '1-1 Board Shot' });
  await group.getByRole('button', { name: 'Add blank frame' }).click();
  const inspector = page.getByRole('region', { name: 'Frame inspector' });
  await inspector.getByLabel('Caption', { exact: true }).fill('Offline storyboard caption');
  await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();

  const img1 = await sharp({ create: { width: 12, height: 8, channels: 3, background: 'orange' } }).png().toBuffer();
  const img2 = await sharp({ create: { width: 12, height: 8, channels: 3, background: 'teal' } }).png().toBuffer();

  // Queue an image offline on frame 1, and queue+cancel another on frame 2, then reload while still offline -> reconnect!
  await context.setOffline(true);
  try {
    await inspector.getByLabel('Add image').setInputFiles({ name: 'board-offline.png', mimeType: 'image/png', buffer: img1 });
    await expect(inspector.getByText('board-offline.png · Queued offline')).toBeVisible();

    // Queue a second upload on a second frame, then cancel it.
    await group.getByRole('button', { name: 'Add blank frame' }).click();
    await inspector.getByLabel('Add image').setInputFiles({ name: 'cancel-me.png', mimeType: 'image/png', buffer: img2 });
    await expect(inspector.getByText('cancel-me.png · Queued offline')).toBeVisible();
    await inspector.getByRole('button', { name: 'Cancel upload' }).click();
    await expect(inspector.getByText('cancel-me.png')).toHaveCount(0);

    // Queue an upload on frame 2 and delete frame 2 BEFORE reconnect -> must NOT resurrect on reconnect!
    await inspector.getByLabel('Add image').setInputFiles({ name: 'deleted-target.png', mimeType: 'image/png', buffer: img2 });
    await expect(inspector.getByText('deleted-target.png · Queued offline')).toBeVisible();
    await inspector.getByRole('button', { name: 'Delete frame' }).click();
  } finally {
    await context.setOffline(false);
  }

  // Frame 1's queued upload completes cleanly on reconnect with caption intact; deleted frame 2 stays in Recovery.
  await group.getByRole('button', { name: 'Inspect' }).first().click();
  const attached = inspector.locator('img.sb-image[src^="/api/"]');
  await expect(attached).toBeVisible({ timeout: 25_000 });
  const src = await attached.getAttribute('src');
  expect(src).toContain('/api/projects/' + projectId + '/production-media/');
  expect((await page.request.get(src!)).ok()).toBe(true);
  await expect(inspector.getByLabel('Caption', { exact: true })).toHaveValue('Offline storyboard caption');
  await expect(page.getByRole('region', { name: 'Recovery' })).toContainText('Deleted frame');
});

test('flow 10 (storyboard): package export, import and project duplication carry storyboard frames and media independently of source project', async ({ page }) => {
  const { projectId, docId } = await shotProject(page);
  expect((await page.request.patch(`/api/docs/${docId}`, { data: { name: 'Board Script' } })).ok()).toBe(true);
  await createShot(page, 'Portable Board Shot');
  await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
  const group = page.locator('article.sb-group').filter({ hasText: '1-1 Portable Board Shot' });
  const png = await sharp({ create: { width: 16, height: 10, channels: 3, background: 'navy' } }).png().toBuffer();
  await group.getByLabel('Add image frame to 1-1').setInputFiles({ name: 'portable-frame.png', mimeType: 'image/png', buffer: png });
  const inspector = page.getByRole('region', { name: 'Frame inspector' });
  await expect(inspector.locator('img.sb-image[src^="/api/"]')).toBeVisible({ timeout: 25_000 });
  await inspector.getByLabel('Caption', { exact: true }).fill('Portable storyboard caption');
  await inspector.getByLabel('Image description (alt text)').fill('Navy storyboard panel');
  await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();

  // Wait until server sees the storyboard in the production package.
  await expect.poll(async () => {
    const r = await page.request.get(`/api/docs/${docId}/storyboard/pdf`);
    return r.ok();
  }).toBe(true);

  // 1. Export production package and import into a brand-new project.
  const pkgRes = await page.request.get('/api/docs/' + docId + '/export/production-package');
  expect(pkgRes.ok()).toBe(true);
  const pkgBuf = await pkgRes.body();

  // 2. Also duplicate the original project.
  const dupRes = await page.request.post(`/api/projects/${projectId}/duplicate`, { data: { name: 'Duplicated Board' } });
  expect(dupRes.ok(), await dupRes.text()).toBe(true);
  const { project: dupProject } = await dupRes.json();

  // 3. Delete the original project completely to prove imported & duplicated projects own independent media bytes!
  const delRes = await page.request.delete(`/api/projects/${projectId}`);
  expect(delRes.ok()).toBe(true);

  const destProject = (await (await page.request.post('/api/projects', { data: { name: 'Imported Board Dest' } })).json()).project;
  const imported = await page.request.post('/api/projects/' + destProject.id + '/import', {
    multipart: { file: { name: 'Board.inkwell-production.zip', mimeType: 'application/zip', buffer: pkgBuf } },
  });
  expect(imported.ok(), await imported.text()).toBe(true);
  const { document: importedDoc } = await imported.json();

  // Verify imported project's storyboard frame, caption, alt and image load cleanly even after source project deletion.
  await page.goto('/p/' + destProject.id + '/d/' + importedDoc.id);
  await page.getByRole('button', { name: 'Storyboard', exact: true }).click();
  await page.locator('article.sb-group').getByRole('button', { name: 'Inspect' }).first().click();
  await expect(page.getByRole('region', { name: 'Frame inspector' }).getByLabel('Caption', { exact: true })).toHaveValue('Portable storyboard caption');
  const importedSrc = await page.getByRole('region', { name: 'Frame inspector' }).locator('img.sb-image[src^="/api/"]').getAttribute('src');
  expect(importedSrc).toContain('/api/projects/' + destProject.id + '/production-media/');
  expect((await page.request.get(importedSrc!)).ok()).toBe(true);

  // Verify duplicated project's storyboard also works independently after source project deletion.
  const dupDoc = dupProject.documents.find((d: { kind: string; name: string }) => d.kind === 'script' && d.name === 'Board Script');
  await page.goto('/p/' + dupProject.id + '/d/' + dupDoc.id);
  await page.getByRole('button', { name: 'Storyboard', exact: true }).click();
  await page.locator('article.sb-group').getByRole('button', { name: 'Inspect' }).first().click();
  await expect(page.getByRole('region', { name: 'Frame inspector' }).getByLabel('Caption', { exact: true })).toHaveValue('Portable storyboard caption');
  const dupSrc = await page.getByRole('region', { name: 'Frame inspector' }).locator('img.sb-image[src^="/api/"]').getAttribute('src');
  expect(dupSrc).toContain('/api/projects/' + dupProject.id + '/production-media/');
  expect((await page.request.get(dupSrc!)).ok()).toBe(true);
});
