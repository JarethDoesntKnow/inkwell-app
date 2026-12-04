import { expect, test } from '@playwright/test';
import sharp from 'sharp';
import { shotProject } from './fixtures/shots';

async function image(name: string, background: string) {
  return {
    name: name + '.png', mimeType: 'image/png',
    buffer: await sharp({ create: { width: 32, height: 20, channels: 3, background } }).png().toBuffer(),
  };
}

test('offline file survives reload, failed upload retries, and cancellation preserves card and caption', async ({ page, context }, info) => {
  test.setTimeout(100_000);
  await shotProject(page);
  const pane = page.locator('.mb-workspace:visible').last();
  await page.getByRole('button', { name: 'Command palette (Ctrl/Cmd+P)', exact: true }).click();
  const palette = page.getByRole('dialog', { name: 'Command palette', exact: true });
  await palette.getByRole('combobox').fill('New mood board');
  await palette.getByRole('option').filter({ hasText: 'New mood board' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'New mood board', exact: true });
  await dialog.getByLabel('Board name').fill('Queue recovery');
  await dialog.getByRole('button', { name: 'Create mood board' }).click();
  await expect(pane.getByRole('heading', { name: 'Queue recovery' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), { timeout: 35_000 }).toBe(true);

  const attempts: string[] = [];
  let fail = true;
  await page.route('**/production-media', route => {
    if (route.request().method() !== 'POST') return route.continue();
    attempts.push(route.request().headers()['idempotency-key']);
    return fail ? route.fulfill({ status: 503, json: { error: 'QA upload failure' } }) : route.continue();
  });
  const choose = pane.getByLabel('Choose board images');
  const card = (name: string) => pane.locator('[data-card-id]').filter({ has: page.getByRole('button', { name: 'Details for ' + name, exact: true }) });
  await context.setOffline(true);
  try {
    await choose.setInputFiles([await image('Retry sketch', 'tomato'), await image('Cancel sketch', 'navy')]);
    await expect(pane.getByText('Upload pending', { exact: true })).toHaveCount(2);
    await card('Cancel sketch').getByRole('button', { name: 'Details for Cancel sketch' }).click();
    await pane.getByRole('textbox', { name: /caption/ }).fill('Retain caption after cancelling');
    await pane.getByRole('button', { name: 'Back to cards' }).click();
    await page.reload();
    await expect(pane.getByText('Upload pending', { exact: true })).toHaveCount(2);
    await expect(card('Cancel sketch')).toContainText('Retain caption after cancelling');
    await page.screenshot({ path: info.outputPath('offline-queue.png') });
    await card('Cancel sketch').getByRole('button', { name: 'Cancel upload' }).click();
    await expect(card('Cancel sketch').getByRole('button', { name: 'Cancel upload' })).toHaveCount(0);
  } finally { await context.setOffline(false); }

  const retry = card('Retry sketch');
  await expect(retry).toContainText('QA upload failure');
  await expect(retry.locator('img[src^="blob:"]')).toBeVisible();
  await expect(retry.locator('img[src^="/api/"]')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('failed-upload.png') });
  fail = false;
  await retry.getByRole('button', { name: 'Retry upload' }).click();
  await expect(retry.locator('img[src^="/api/"]')).toBeVisible({ timeout: 20_000 });
  await expect(card('Cancel sketch')).toContainText('Retain caption after cancelling');
  expect(attempts).toEqual([attempts[0], attempts[0]]);
  expect(attempts[0]).toBeTruthy();
  await page.reload();
  await expect(retry.locator('img[src^="/api/"]')).toBeVisible();
  await expect(card('Cancel sketch')).toContainText('Retain caption after cancelling');
  await expect(card('Cancel sketch').getByRole('button', { name: 'Cancel upload' })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('recovered-queue.png') });
});
