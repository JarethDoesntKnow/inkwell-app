import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import sharp from 'sharp';
import { createShot, shotProject } from './fixtures/shots';

test('a logged-out share reaches only its current active references and revocation stops image requests', async ({ page, browser }) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Master');
  const image = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'blue' } }).png().toBuffer();
  await page.getByLabel('Add reference image').setInputFiles({ name: 'reference.png', mimeType: 'image/png', buffer: image });
  await expect(page.locator('.shot-reference[src^="/api/"]')).toBeVisible();
  await page.getByLabel('Image description').fill('Blue reference');
  await expect.poll(async () => {
    const response = await page.request.get('/api/docs/' + docId + '/shot-list/csv');
    return response.text();
  }).toContain('Master');
  const endpoint = '/api/projects/' + projectId + '/share-links';
  const response = await page.request.post(endpoint, { data: { kind: 'shot-list', docId } });
  expect(response.ok()).toBe(true);
  const { link } = await response.json();
  const guest = await browser.newContext();
  try {
    const shared = await guest.newPage();
    const publicUrl = '/api/public/share/' + link.token;
    await shared.goto(link.url);
    await expect(shared.getByRole('heading', { name: /Master/ })).toBeVisible();
    await expect(shared.getByAltText('Blue reference')).toBeVisible();
    const data = await (await shared.request.get(publicUrl)).text();
    expect(data).not.toContain('private action');
    expect(data).not.toContain('lineId');
    expect(data).not.toContain('/api/projects/');
    const asset = await shared.getByAltText('Blue reference').getAttribute('src');
    expect((await shared.request.get(asset!)).status()).toBe(200);
    expect((await shared.request.get(publicUrl + '/media/' + crypto.randomUUID())).status()).toBe(404);
    expect((await new AxeBuilder({ page: shared }).analyze()).violations.map(violation => violation.id)).toEqual([]);
    expect((await page.request.delete(endpoint + '/' + link.token)).ok()).toBe(true);
    expect((await shared.request.get(asset!)).status()).toBe(404);
    await shared.reload();
    await expect(shared.getByRole('heading', { name: 'Link not available' })).toBeVisible();
  } finally { await guest.close(); }
});

test('flow 9 (storyboard): logged-out storyboard share isolates DTO & media from shot references, passes axe in light/dark desktop/390px, and revokes immediately', async ({ page, browser }) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Board Master');

  // Attach a shot reference image and private shot notes — neither may leak into storyboard share!
  const refImg = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'yellow' } }).png().toBuffer();
  await page.getByLabel('Notes', { exact: true }).fill('PRIVATE_SHOT_NOTE');
  await page.getByLabel('Add reference image').setInputFiles({ name: 'shot-ref.png', mimeType: 'image/png', buffer: refImg });
  const shotRefEl = page.locator('.shot-reference[src^="/api/"]');
  await expect(shotRefEl).toBeVisible({ timeout: 25_000 });
  const shotRefSrc = await shotRefEl.getAttribute('src');
  const shotRefAssetId = shotRefSrc!.split('/').at(-1)!.split('?')[0];

  // Open storyboard and add one active image frame + one deleted recovery frame.
  await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
  const group = page.locator('article.sb-group').filter({ hasText: '1-1 Board Master' });
  const frameImg = await sharp({ create: { width: 16, height: 9, channels: 3, background: 'crimson' } }).png().toBuffer();
  await group.getByLabel('Add image frame to 1-1').setInputFiles({ name: 'panel-1.png', mimeType: 'image/png', buffer: frameImg });
  const inspector = page.getByRole('region', { name: 'Frame inspector' });
  await expect(inspector.locator('img.sb-image[src^="/api/"]')).toBeVisible({ timeout: 25_000 });
  await inspector.getByLabel('Caption', { exact: true }).fill('Public storyboard panel');
  await inspector.getByLabel('Image description (alt text)').fill('Crimson storyboard sketch');

  await group.getByRole('button', { name: 'Add blank frame' }).click();
  await inspector.getByLabel('Caption', { exact: true }).fill('PRIVATE_RECOVERY_CAPTION');
  await inspector.getByRole('button', { name: 'Delete frame' }).click();

  await expect.poll(async () => {
    const res = await page.request.get(`/api/docs/${docId}/storyboard/pdf`);
    return res.ok();
  }).toBe(true);

  const endpoint = '/api/projects/' + projectId + '/share-links';
  const created = await page.request.post(endpoint, { data: { kind: 'storyboard', docId } });
  expect(created.ok(), await created.text()).toBe(true);
  const { link } = await created.json();

  const guest = await browser.newContext();
  try {
    const shared = await guest.newPage();
    const publicUrl = '/api/public/share/' + link.token;
    await shared.goto(link.url);
    await expect(shared.getByRole('heading', { name: /Board Master/ })).toBeVisible();
    await expect(shared.getByText('Public storyboard panel')).toBeVisible();
    await expect(shared.getByAltText('Crimson storyboard sketch')).toBeVisible();

    const rawJson = await (await shared.request.get(publicUrl)).text();
    expect(rawJson).not.toContain('private action');
    expect(rawJson).not.toContain('PRIVATE_SHOT_NOTE');
    expect(rawJson).not.toContain('PRIVATE_RECOVERY_CAPTION');
    expect(rawJson).not.toContain(shotRefAssetId);
    expect(rawJson).not.toContain('lineId');
    expect(rawJson).not.toContain('/api/projects/');

    // Frame image is reachable (200), while shot reference asset ID & random UUID return 404!
    const frameAssetUrl = await shared.getByAltText('Crimson storyboard sketch').getAttribute('src');
    expect((await shared.request.get(frameAssetUrl!)).status()).toBe(200);
    expect((await shared.request.get(publicUrl + '/media/' + shotRefAssetId)).status()).toBe(404);
    expect((await shared.request.get(publicUrl + '/media/' + crypto.randomUUID())).status()).toBe(404);

    // Asserted axe scans across light & dark themes at desktop (1400px) and mobile (390px).
    for (const theme of ['dark', 'light'] as const) {
      await shared.evaluate(t => { document.documentElement.dataset.theme = t; }, theme);
      for (const width of [1400, 390]) {
        await shared.setViewportSize({ width, height: 900 });
        const axe = await new AxeBuilder({ page: shared }).analyze();
        expect(axe.violations.map(v => `${theme}@${width}:${v.id}`)).toEqual([]);
      }
    }

    // Revoke share link -> immediate 404 on BOTH existing image URL and public JSON, and reload shows unavailable.
    expect((await page.request.delete(endpoint + '/' + link.token)).ok()).toBe(true);
    expect((await shared.request.get(frameAssetUrl!)).status()).toBe(404);
    expect((await shared.request.get(publicUrl)).status()).toBe(404);
    await shared.reload();
    await expect(shared.getByRole('heading', { name: 'Link not available' })).toBeVisible();
  } finally {
    await guest.close();
  }
});
