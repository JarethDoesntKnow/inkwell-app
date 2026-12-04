import { test, expect, type Page } from '@playwright/test';
import { asAdmin } from './helpers';

async function script(page: Page) {
  await asAdmin(page);
  const { project } = await (await page.request.post('/api/projects', { data: { name: `Export help ${Date.now()}` } })).json();
  const { document } = await (
    await page.request.post(`/api/projects/${project.id}/import`, {
      multipart: { file: { name: 'Pilot.fountain', mimeType: 'text/plain', buffer: Buffer.from('INT. OBSERVATORY - NIGHT\n\nMaya waits.\n') } },
    })
  ).json();
  await page.goto(`/p/${project.id}/d/${document.id}`);
  await expect(page.locator('.pm-script:visible')).toBeVisible();
  return { pid: project.id as string, did: document.id as string };
}

const contents = async (download: import('@playwright/test').Download) => Buffer.concat(await (await download.createReadStream()).toArray());

test('labeled Export downloads Fountain and PDF without the command palette', async ({ page }) => {
  await script(page);
  const exportButton = page.getByRole('button', { name: 'Export / print', exact: true });
  await expect(exportButton).toContainText('Export');
  await exportButton.click();
  await page.getByRole('radio', { name: /Fountain/ }).click();
  const fountain = await Promise.all([page.waitForEvent('download'), page.getByRole('dialog').getByRole('button', { name: 'Export', exact: true }).click()]);
  expect((await contents(fountain[0])).toString()).toContain('INT. OBSERVATORY - NIGHT');
  await exportButton.click();
  await page.getByRole('radio', { name: /^PDF/ }).click();
  const pdf = await Promise.all([page.waitForEvent('download'), page.getByRole('dialog').getByRole('button', { name: 'Export', exact: true }).click()]);
  expect((await contents(pdf[0])).subarray(0, 5).toString()).toBe('%PDF-');
});

test('Import is labeled and opens the import file chooser', async ({ page }) => {
  await script(page);
  const button = page.getByRole('button', { name: 'Import file', exact: true });
  await expect(button).toContainText('Import');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button.click()]);
  expect(await chooser.element().getAttribute('accept')).toContain('.fdx');
  expect(await chooser.element().getAttribute('accept')).toContain('.pdf');
  await chooser.setFiles({ name: 'Imported.fountain', mimeType: 'text/plain', buffer: Buffer.from('EXT. GARDEN - DAY\n\nBirdsong.\n') });
  await expect(page.locator('.pm-script:visible')).toContainText('EXT. GARDEN - DAY');
});

test('tooltips work on clipped ribbon icons, remain hoverable, and dismiss with Escape', async ({ page }) => {
  await script(page);
  const button = page.getByRole('button', { name: 'Print preview', exact: true });
  await button.hover();
  const tip = page.getByRole('tooltip');
  await expect(tip).toHaveText('Print preview');
  await expect(button).toHaveAttribute('aria-describedby', (await tip.getAttribute('id')) as string);
  const b = await tip.boundingBox();
  expect(b!.x).toBeGreaterThanOrEqual(44);
  expect(b!.y).toBeGreaterThanOrEqual(0);
  await tip.hover();
  await page.waitForTimeout(450);
  await expect(tip).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tip).toHaveCount(0);
  await expect(button).not.toHaveAttribute('aria-describedby');
});

test('tooltips appear on keyboard focus and leave no hint after an action or blur', async ({ page }) => {
  await script(page);
  await page.mouse.move(900, 650);
  const button = page.getByRole('button', { name: 'Export / print', exact: true });
  await button.focus();
  await expect(page.getByRole('tooltip')).toContainText('Export Pilot');
  await page.locator('.editor-scroll').evaluate((e) => {
    e.scrollTop = 200;
  });
  await expect(page.getByRole('tooltip')).toContainText('Export Pilot');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('tooltip')).not.toHaveText(/Export Pilot/);
  await button.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Export', exact: true })).toBeVisible();
  await expect(page.getByRole('tooltip')).toHaveCount(0);
});

test('Export stays on screen with many tabs and exports the document in its pane', async ({ page }) => {
  const { pid } = await script(page);
  await page.getByRole('button', { name: 'Open cards beside this script' }).click();
  const many = [];
  for (let i = 0; i < 5; i++) {
    const result = await (
      await page.request.post(`/api/projects/${pid}/import`, {
        multipart: { file: { name: `Long document name ${i}.fountain`, mimeType: 'text/plain', buffer: Buffer.from(`EXT. OTHER ${i} - DAY\n\nRain.\n`) } },
      })
    ).json();
    many.push(result.document.id);
  }
  for (const id of many) {
    await page.goto(`/p/${pid}/d/${id}`);
    await expect(page.locator('.pm-script:visible').filter({ hasText: 'EXT. OTHER' })).toHaveCount(1);
  }
  const original = page.locator('.leaf').filter({ has: page.getByRole('tab', { name: 'Cards: Pilot', exact: true }) });
  const button = original.getByRole('button', { name: 'Export / print', exact: true });
  await expect(button).toBeInViewport();
  await button.click();
  await page.getByRole('radio', { name: /Fountain/ }).click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('dialog').getByRole('button', { name: 'Export', exact: true }).click()]);
  expect((await contents(download)).toString()).toContain('INT. OBSERVATORY - NIGHT');
});

test('a phone has a visible 44px Export action and a usable format picker', async ({ page, browser }, testInfo) => {
  const { pid, did } = await script(page);
  const context = await browser.newContext({
    storageState: await page.context().storageState(),
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const phone = await context.newPage();
  await phone.goto(`/p/${pid}/d/${did}`);
  const button = phone.getByRole('button', { name: 'Export / print', exact: true });
  await expect(button).toBeInViewport();
  const box = await button.boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(44);
  expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await phone.screenshot({ path: testInfo.outputPath('phone-export.png') });
  await button.tap();
  await expect(phone.getByRole('dialog', { name: 'Export', exact: true })).toBeVisible();
  await expect(phone.getByRole('radio', { name: /^PDF/ })).toBeVisible();
  await expect(phone.getByRole('tooltip')).toHaveCount(0);
  await context.close();
});

test('briefly leaving an icon before its tooltip opens does not lose the hint', async ({ page }) => {
  await script(page);
  const button = page.getByRole('button', { name: 'Print preview', exact: true });
  await button.hover();
  await page.waitForTimeout(100);
  await page.mouse.move(800, 600);
  await page.waitForTimeout(35);
  await button.hover();
  await expect(page.getByRole('tooltip')).toHaveText('Print preview', { timeout: 1500 });
});
