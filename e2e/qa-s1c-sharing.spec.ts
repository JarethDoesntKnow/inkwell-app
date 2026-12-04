import { expect, test } from '@playwright/test';
import sharp from 'sharp';
import { asAdmin } from './helpers';
import { createShot, shotProject } from './fixtures/shots';

test('a crew link exposes current shot fields and loses both image variants after deletion', async ({ page, browser }, info) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Crew setup');
  const note = 'Keep the <prop> by the door.';
  await page.getByRole('textbox', { name: 'Notes', exact: true }).fill(note);
  const png = await sharp({ create: { width: 16, height: 12, channels: 3, background: 'navy' } }).png().toBuffer();
  await page.getByLabel('Add reference image').setInputFiles({ name: 'crew.png', mimeType: 'image/png', buffer: png });
  await expect(page.locator('.shot-reference[src^="/api/"]')).toBeVisible();
  await page.getByLabel('Image description').fill('Crew reference');

  const created = await page.request.post('/api/projects/' + projectId + '/share-links', { data: { kind: 'shot-list', docId } });
  expect(created.ok(), await created.text()).toBe(true);
  const { link } = await created.json();
  const context = await browser.newContext();
  try {
    const guest = await context.newPage();
    const endpoint = '/api/public/share/' + link.token;
    await expect.poll(async () => (await (await guest.request.get(endpoint)).text()).includes('Crew reference')).toBe(true);
    await guest.goto(link.url);
    await expect(guest.getByRole('heading', { name: /Crew setup/ })).toBeVisible();
    await expect(guest.getByText(note, { exact: true })).toBeVisible();
    await expect(guest.getByText(/private action/)).toHaveCount(0);
    const picture = guest.getByAltText('Crew reference');
    await expect(picture).toBeVisible();
    await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(16);
    await guest.screenshot({ path: info.outputPath('crew-share.png'), fullPage: true });

    const response = await guest.request.get(endpoint);
    expect(response.headers()['cache-control']).toContain('no-store');
    const payload = await response.json();
    expect(payload.data.shots).toHaveLength(1);
    expect(Object.keys(payload.data.shots[0]).sort()).toEqual([
      'angle', 'equipment', 'estimatedMinutes', 'images', 'label', 'lensMm', 'movement',
      'needsReview', 'notes', 'sceneHeading', 'sceneNumber', 'size', 'title',
    ]);
    expect(await response.text()).not.toContain('private action');
    expect(await response.text()).not.toContain(projectId);
    expect(await response.text()).not.toContain(docId);
    const [imageUrl] = (await picture.getAttribute('src'))!.split('?');
    expect((await guest.request.get(imageUrl + '?variant=full')).status()).toBe(200);

    await page.getByRole('button', { name: 'Delete shot', exact: true }).click();
    await expect.poll(async () => (await (await guest.request.get(endpoint)).text()).includes('Crew setup')).toBe(false);
    for (const variant of ['full', 'thumb']) {
      expect((await guest.request.get(imageUrl + '?variant=' + variant)).status()).toBe(404);
    }
    await guest.reload();
    await expect(guest.getByText('This script has no active shots.')).toBeVisible();

    expect((await page.request.delete('/api/docs/' + docId)).ok()).toBe(true);
    expect((await guest.request.get(endpoint)).status()).toBe(404);
    expect((await guest.request.get(imageUrl)).status()).toBe(404);
  } finally {
    await context.close();
  }
});

test('an upload completed after shot removal stays unattached', async ({ page, browser }) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Remove during upload');
  await expect(page.getByRole('status').filter({ hasText: 'unestimated' })).toContainText('Saved');
  const context = await browser.newContext();
  let finishUpload!: () => void;
  let sawUpload!: () => void;
  const uploadStarted = new Promise<void>(resolve => { sawUpload = resolve; });
  const uploadMayFinish = new Promise<void>(resolve => { finishUpload = resolve; });
  try {
    const editor = await context.newPage();
    await asAdmin(editor);
    await editor.goto('/p/' + projectId + '/d/' + docId);
    await editor.getByRole('button', { name: 'Shot list', exact: true }).click();
    await editor.getByRole('button', { name: /Remove during upload/ }).click();
    await editor.route('**/production-media', async route => {
      sawUpload();
      await uploadMayFinish;
      await route.continue();
    });
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'teal' } }).png().toBuffer();
    await editor.getByLabel('Add reference image').setInputFiles({ name: 'pending.png', mimeType: 'image/png', buffer: png });
    await uploadStarted;
    await page.getByRole('button', { name: 'Delete shot', exact: true }).click();
    await expect(editor.getByRole('button', { name: 'Restore shot', exact: true })).toBeVisible();
    const completed = editor.waitForResponse(response => response.url().endsWith('/production-media') && response.request().method() === 'POST');
    finishUpload();
    expect((await completed).status()).toBe(201);
    await expect(editor.getByText('Restore the shot before attaching the uploaded image.', { exact: false })).toBeVisible();
    await expect(editor.locator('.shot-reference[src^="/api/"]')).toHaveCount(0);
  } finally {
    finishUpload();
    await context.close();
  }
});
