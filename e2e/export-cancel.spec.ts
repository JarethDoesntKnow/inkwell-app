import { expect, test, type Page } from '@playwright/test';
import { asAdmin } from './helpers';

/** Tester report: pressing Cancel after Export still brought up the browser's Save As dialog. */

// The service worker would answer font requests itself, out of reach of page.route.
test.use({ serviceWorkers: 'block' });

async function openExport(page: Page, file = 'Cancel test.fountain', body = 'INT. ATTIC - DAY\n\nThe roof leaks.\n') {
  await asAdmin(page);
  const { project } = await (await page.request.post('/api/projects', { data: { name: `Export cancel ${Date.now()}` } })).json();
  const { document } = await (await page.request.post(`/api/projects/${project.id}/import`, {
    multipart: { file: { name: file, mimeType: 'text/plain', buffer: Buffer.from(body) } },
  })).json();
  await page.goto(`/p/${project.id}/d/${document.id}`);
  await expect(page.locator('.pm-script:visible')).toContainText('The roof leaks.');
  await page.getByRole('button', { name: 'Export / print' }).click();
  return page.getByRole('dialog', { name: 'Export', exact: true });
}

/** Hold the PDF fonts back so the export is still running when Cancel is pressed. */
async function holdFonts(page: Page) {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let requested = false;
  await page.route('**/fonts/CourierPrime-*.ttf', async (route) => {
    requested = true;
    await held;
    await route.continue();
  });
  return { release, requested: () => requested };
}

for (const close of ['Cancel', 'Escape', 'Close'] as const) {
  test(`${close} during a PDF export stops it before anything is saved`, async ({ page }) => {
    const fonts = await holdFonts(page);
    const dialog = await openExport(page);
    let downloads = 0;
    page.on('download', () => downloads++);
    await dialog.getByRole('button', { name: 'Export', exact: true }).click();
    await expect.poll(fonts.requested).toBe(true);
    if (close === 'Escape') await page.keyboard.press('Escape');
    else if (close === 'Close') await dialog.getByRole('button', { name: /^Close/ }).click();
    else await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    fonts.release();
    await page.waitForTimeout(2500);
    expect(downloads).toBe(0);
    await expect(page.getByText(/Export failed/)).toHaveCount(0);
    await expect(page.getByText(/^Exported /)).toHaveCount(0);
  });
}

test('Cancel before exporting saves nothing, and a later export still downloads', async ({ page }) => {
  const dialog = await openExport(page);
  let downloads = 0;
  page.on('download', () => downloads++);
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await page.waitForTimeout(1000);
  expect(downloads).toBe(0);
  await page.getByRole('button', { name: 'Export / print' }).click();
  const again = page.getByRole('dialog', { name: 'Export', exact: true });
  const [file] = await Promise.all([page.waitForEvent('download'), again.getByRole('button', { name: 'Export', exact: true }).click()]);
  expect(file.suggestedFilename()).toMatch(/\.pdf$/);
});
