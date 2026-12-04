import { test, expect, type Page } from '@playwright/test';
import { unzipSync } from 'fflate';
import { asAdmin } from './helpers';
import { extractPdfItems } from '../apps/server/src/modules/pdf/public.js';

async function expectPagesFit(page: Page) {
  await expect.poll(() => page.locator('.preview-pages').evaluate((pages) => {
    const body = pages.parentElement!.getBoundingClientRect();
    return [...pages.querySelectorAll('.ppage')].every((page) => {
      const box = page.getBoundingClientRect();
      return box.left >= body.left && box.right <= body.right;
    });
  })).toBe(true);
}

async function openExport(page: Page) {
  await asAdmin(page);
  const { project } = await (await page.request.post('/api/projects', { data: { name: `Watermark preview ${Date.now()}` } })).json();
  const { document } = await (await page.request.post(`/api/projects/${project.id}/import`, {
    multipart: { file: { name: 'Preview.fountain', mimeType: 'text/plain', buffer: Buffer.from('Title: Watermark test\nAuthor: Inkwell\n\nINT. STUDIO - DAY\n\nMaya waits.\n\n[[A private note.]]\n') } },
  })).json();
  await page.goto(`/p/${project.id}/d/${document.id}`);
  await expect(page.locator('.pm-script:visible')).toBeVisible();
  await page.getByRole('button', { name: 'Export / print', exact: true }).click();
  return page.getByRole('dialog', { name: 'Export', exact: true });
}

test('export passes watermark, title page and notes to preview and back', async ({ page }, testInfo) => {
  const dialog = await openExport(page);
  await dialog.getByLabel(/Watermark recipients/).fill('  Jane Producer  ');
  await dialog.getByLabel('PDF with notes', { exact: false }).check();
  await dialog.getByRole('button', { name: 'Print preview', exact: true }).click();
  const preview = page.locator('.panel').filter({ has: page.getByRole('textbox', { name: 'Watermark', exact: true }) });
  await expect(preview.getByRole('textbox', { name: 'Watermark', exact: true })).toHaveValue('Jane Producer');
  await expect(preview.getByRole('checkbox', { name: 'Title page', exact: true })).toBeChecked();
  await expect(preview.getByLabel('With notes', { exact: true })).toBeChecked();
  await expect(preview.locator('.ppage[aria-label="Title page"] .wm')).toHaveText('JANE PRODUCER');
  await expect(preview.locator('.ppage[aria-label="Page 1"] .wm')).toHaveText('JANE PRODUCER');
  await expect(preview.locator('.preview-pages')).toContainText('A private note.');
  await expectPagesFit(page);
  await page.screenshot({ path: testInfo.outputPath('watermark-preview-desktop.png') });
  await preview.getByRole('checkbox', { name: 'Title page', exact: true }).uncheck();
  await preview.getByRole('textbox', { name: 'Watermark', exact: true }).fill('');
  await preview.getByRole('textbox', { name: 'Watermark', exact: true }).pressSequentially('Studio Reader');
  await expect(preview.locator('.ppage[aria-label="Title page"]')).toHaveCount(0);
  await preview.getByRole('button', { name: 'Export PDF…', exact: true }).click();
  await expect(dialog.getByLabel(/Watermark recipients/)).toHaveValue('Studio Reader');
  await expect(dialog.getByLabel('Include title page')).not.toBeChecked();
  await expect(dialog.getByLabel('PDF with notes', { exact: false })).toBeChecked();
  const [download] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: 'Export', exact: true }).click()]);
  expect(download.suggestedFilename()).toBe('Watermark test - Studio Reader.pdf');
  const bytes = Buffer.concat(await (await download.createReadStream()).toArray());
  expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
  const pdf = await extractPdfItems(bytes);
  expect(pdf.items.map((item) => item.str).join(' ')).toContain('STUDIO READER');
  expect(pdf.pages).toBe(1);
});

test('batch preview switches recipients and preserves separate watermarked exports', async ({ page }, testInfo) => {
  const dialog = await openExport(page);
  await dialog.getByLabel(/Watermark recipients/).fill(' Jane Producer, \n Studio Reader ,');
  await dialog.getByLabel('Include title page').uncheck();
  await dialog.getByRole('button', { name: 'Print preview', exact: true }).click();
  const recipient = page.getByRole('combobox', { name: 'Preview recipient', exact: true });
  await expect(recipient).toHaveValue('0');
  const preview = page.locator('.panel').filter({ has: recipient });
  await expect(preview.locator('.ppage .wm')).toHaveText(['JANE PRODUCER']);
  await recipient.selectOption({ label: 'Studio Reader' });
  await expect(preview.locator('.ppage .wm')).toHaveText(['STUDIO READER']);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(recipient).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await expectPagesFit(page);
  await page.screenshot({ path: testInfo.outputPath('watermark-preview-phone.png') });
  await preview.getByRole('button', { name: 'Export PDF…', exact: true }).click();
  await expect(dialog.getByLabel(/Watermark recipients/)).toHaveValue(' Jane Producer, \n Studio Reader ,');
  const [download] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: 'Export', exact: true }).click()]);
  const files = unzipSync(Buffer.concat(await (await download.createReadStream()).toArray()));
  expect(Object.keys(files)).toEqual(['Watermark test - Jane Producer.pdf', 'Watermark test - Studio Reader.pdf']);
  for (const [name, file] of Object.entries(files)) {
    const pdf = await extractPdfItems(file);
    const text = pdf.items.map((item) => item.str).join(' ');
    expect(text).toContain(name.includes('Jane') ? 'JANE PRODUCER' : 'STUDIO READER');
    expect(text).not.toContain(name.includes('Jane') ? 'STUDIO READER' : 'JANE PRODUCER');
    expect(pdf.pages).toBe(1);
  }
});

test('empty watermark stays empty in preview', async ({ page }) => {
  const dialog = await openExport(page);
  await dialog.getByLabel(/Watermark recipients/).fill(' , \n ');
  await dialog.getByRole('button', { name: 'Print preview', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Watermark', exact: true })).toHaveValue('');
  await expect(page.locator('.ppage .wm')).toHaveCount(0);
});
