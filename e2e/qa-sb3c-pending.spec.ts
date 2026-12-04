import { execFileSync } from 'node:child_process';
import { expect, test } from '@playwright/test';
import sharp from 'sharp';
import { createShot, shotProject } from './fixtures/shots';

test.use({ serviceWorkers: 'block' });

test('an uncommitted replacement is identified in Preview while the original remains attached', async ({ page, context }, info) => {
  await shotProject(page);
  await createShot(page, 'Pending replacement');
  await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
  const board = page.locator('.leaf .sb-view:visible');
  const inspector = board.getByRole('region', { name: 'Frame inspector' });
  async function image(name: string, background: string) {
    return {
      name, mimeType: 'image/png',
      buffer: await sharp({ create: { width: 96, height: 54, channels: 3, background } }).png().toBuffer(),
    };
  }
  await board.getByLabel('Add image frame to 1-1').setInputFiles(await image('original.png', 'red'));
  await expect(inspector.locator('img[src^="/api/"]')).toBeVisible();
  const original = await inspector.locator('img[src^="/api/"]').getAttribute('src');
  const tabs = page.getByRole('tablist', { name: 'Right sidebar views' });
  if (!(await tabs.isVisible())) await page.keyboard.press('Control+Shift+\\');
  await tabs.getByRole('tab', { name: 'Storyboard' }).click();
  await expect(page.locator('aside.sidebar.right .sb-card')).toBeVisible();
  await context.setOffline(true);
  try {
    await inspector.getByLabel('Replace image').setInputFiles(await image('replacement.png', 'blue'));
    await expect(board.locator('.sb-card')).toContainText('Pending upload');
    await expect(board.locator('.sb-card img[src^="blob:"]')).toBeVisible();
    await expect(inspector.getByRole('status')).toContainText('replacement.png · Queued offline');
    await expect(inspector.locator('img[src^="/api/"]')).toHaveAttribute('src', original!);
    await expect(page.locator('aside.sidebar.right .sb-card')).toContainText('Pending upload');
    await inspector.getByRole('button', { name: 'Preview', exact: true }).press('Enter');
    const preview = page.getByRole('dialog', { name: /Preview/ });
    await expect(preview).toBeVisible();
    await page.screenshot({ animations: 'disabled', path: info.outputPath('pending-replacement-preview.png') });
    await expect.soft(preview, 'Preview should indicate that a replacement is queued').toContainText(/pending upload|queued offline/i, { timeout: 1500 });
    await page.keyboard.press('Escape');
    await inspector.getByRole('button', { name: 'Cancel upload' }).click();
    await expect(inspector.locator('.sb-upload-box')).toHaveCount(0);
    await expect(inspector.locator('img[src^="/api/"]')).toHaveAttribute('src', original!);
  } finally {
    await context.setOffline(false);
  }
});

test('an uploading first image stays distinct from a blank frame in Graph and Recovery', async ({ page }, info) => {
  await shotProject(page);
  await createShot(page, 'Queued graph shot');
  await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
  const board = page.locator('.sb-view:visible');
  const inspector = board.getByRole('region', { name: 'Frame inspector' });
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/production-media', async route => {
    if (route.request().method() === 'POST') {
      await held;
      await route.abort();
      return;
    }
    await route.continue();
  });
  try {
    await board.getByLabel('Add image frame to 1-1').setInputFiles({
      name: 'first-image.png', mimeType: 'image/png',
      buffer: await sharp({ create: { width: 96, height: 54, channels: 3, background: 'green' } }).png().toBuffer(),
    });
    await expect(board.locator('.sb-card')).toContainText('Uploading');
    await expect(inspector.locator('.sb-frame-media').first()).toContainText('Pending upload');
    await inspector.getByRole('button', { name: 'Preview', exact: true }).click();
    const preview = page.getByRole('dialog', { name: /Preview/ });
    await expect(preview).toContainText('Pending upload');
    await expect(preview.locator('img[src^="blob:"]')).toBeVisible();
    await page.keyboard.press('Escape');
    await inspector.getByLabel('Caption', { exact: true }).fill('Queued graph frame');
    await page.getByRole('button', { name: 'Graph view', exact: true }).click();
    await page.getByRole('button', { name: 'Graph settings', exact: true }).click();
    const frames = page.locator('.graph-panel').getByLabel('Frames', { exact: true });
    await frames.check();
    await page.getByRole('button', { name: 'Graph settings', exact: true }).click();
    const node = page.locator('.graph-panel g[data-node-id^="storyboard-frame:"]').filter({ hasText: 'Queued graph frame' });
    await node.press('Space');
    await page.getByRole('complementary', { name: 'Node details' }).getByRole('button', { name: 'Open', exact: true }).click();
    const details = page.getByRole('region', { name: 'Frame details' });
    await expect(details).toContainText('Queued graph frame');
    await expect(page.locator('.tab.active .tab-title')).toHaveText('Queued graph frame');
    await page.screenshot({ animations: 'disabled', path: info.outputPath('pending-frame-entity.png') });
    await expect.soft(details).toContainText(/pending upload|uploading/i, { timeout: 1500 });
    await page.getByRole('button', { name: '1-1 Queued graph shot', exact: true }).click();
    const shotFrames = page.getByRole('region', { name: 'Storyboard frames' });
    const frameBacklink = shotFrames.getByRole('button', { name: /Queued graph frame.*Pending upload/ });
    await expect(frameBacklink).toBeVisible();
    await frameBacklink.click();
    await inspector.getByRole('button', { name: 'Delete frame' }).click();
    const recovery = board.getByRole('region', { name: 'Recovery' });
    await expect(recovery).toContainText('Deleted frame');
    await page.screenshot({ animations: 'disabled', path: info.outputPath('pending-frame-recovery.png') });
    await expect.soft(recovery).toContainText(/pending upload|uploading/i, { timeout: 1500 });
    await board.getByRole('button', { name: 'Export PDF' }).click();
    const pdf = page.getByRole('dialog', { name: 'Export storyboard PDF' });
    await expect(pdf.getByRole('status')).not.toContainText('pending upload');
    await pdf.getByLabel(/Include recovery items/).check();
    await expect(pdf.getByRole('status')).toContainText('1 pending upload');
    const download = page.waitForEvent('download');
    await pdf.getByRole('button', { name: 'Download PDF' }).click();
    const exported = execFileSync('pdftotext', ['-raw', await (await download).path(), '-'], { encoding: 'utf8' });
    expect(exported).toContain('Pending upload');
    expect(exported).toContain('Queued graph frame');
    expect(exported).toMatch(/1 recovery\b/i);
    expect(exported).not.toContain('Blank frame');
  } finally {
    release();
  }
});

test('Missing image keeps a frame whose attached image returns 404', async ({ page }, info) => {
  await shotProject(page);
  await createShot(page, 'Unavailable coverage');
  await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
  const board = page.locator('.sb-view:visible');
  await board.getByLabel('Add image frame to 1-1').setInputFiles({
    name: 'coverage.png', mimeType: 'image/png',
    buffer: await sharp({ create: { width: 24, height: 16, channels: 3, background: 'purple' } }).png().toBuffer(),
  });
  await expect(board.locator('.sb-card img[src^="/api/"]')).toBeVisible();
  await page.route('**/production-media/*?variant=*', route => route.fulfill({ status: 404 }));
  await page.reload();
  await expect(board.locator('.sb-card')).toContainText('Image unavailable');
  await board.getByLabel('Missing image', { exact: true }).check();
  await page.screenshot({ animations: 'disabled', path: info.outputPath('missing-image-filter.png') });
  await expect(board.locator('.sb-card')).toContainText('Image unavailable', { timeout: 1500 });
});
