import { expect, test, type Locator, type Page } from '@playwright/test';
// builder: the modular refactor removed the package root export and moved pdfText into the server pdf module; same functions from their module entries.
import { parseFountain, writeJson } from '@inkwell/shared/modules/transfer';
import type { ScriptDoc } from '@inkwell/shared/kernel';
import { extractPdfItems } from '../apps/server/src/modules/pdf/public.js';
import { asAdmin } from './helpers';

const sample = 'Title: Range test\nAuthor: Inkwell\n\nINT. ATTIC - DAY #1#\n\nThe roof leaks.\n\nINT. KITCHEN - DAY #2#\n\nThe kettle whistles.\n\nINT. STUDIO - DAY #2A#\n\nThe camera rolls.\n\nEXT. PIER - DAY #3#\n\nA boat docks.\n\nEXT. GARDEN - DAY #4#\n\nA robin lands.\n';

async function openExport(page: Page, script: ScriptDoc) {
  await asAdmin(page);
  const { project } = await (await page.request.post('/api/projects', { data: { name: 'Range export' } })).json();
  const { document } = await (await page.request.post(`/api/projects/${project.id}/import`, {
    multipart: { file: { name: 'Range test.json', mimeType: 'application/json', buffer: Buffer.from(writeJson(script)) } },
  })).json();
  await page.goto(`/p/${project.id}/d/${document.id}`);
  await expect(page.locator('.pm-script:visible')).toContainText('A robin lands.');
  await page.getByRole('button', { name: 'Export / print' }).click();
  return page.getByRole('dialog', { name: 'Export', exact: true });
}

async function downloaded(page: Page, dialog: Locator) {
  const [file] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: 'Export', exact: true }).click()]);
  return Buffer.concat(await (await file.createReadStream()).toArray());
}

test('a PDF page range preserves source labels and persists through preview', async ({ page }, testInfo) => {
  const script = parseFountain(sample);
  const headings = script.blocks.filter((block) => block.kind === 'line' && block.type === 'scene');
  script.meta.lockedPages = {
    locked: true,
    anchors: headings.slice(1).map((block, index) => ({ blockId: block.id, label: ['3', '3A', '4', '5'][index], offset: 0 })),
  };
  const dialog = await openExport(page, script);
  const scope = dialog.getByLabel('Export range');
  await scope.selectOption('pages');
  const submit = dialog.getByRole('button', { name: 'Export', exact: true });
  await expect(submit).toBeDisabled();
  await dialog.getByLabel('From page').selectOption('3A');
  await expect(dialog.getByLabel('Through page')).toHaveValue('3A');
  await dialog.getByLabel('Through page').selectOption('4');

  await dialog.getByRole('radio', { name: /Fountain/ }).click();
  await expect(submit).toBeDisabled();
  await expect(dialog.getByText(/Page ranges are available for PDF/)).toBeVisible();
  await dialog.getByRole('radio', { name: /^PDF/ }).click();
  await dialog.getByLabel('Include title page').uncheck();
  await page.screenshot({ path: testInfo.outputPath('page-range-desktop.png') });
  await dialog.getByRole('button', { name: 'Print preview' }).click();

  const labels = page.locator('.preview-pages .ppage');
  await expect(labels).toHaveCount(2);
  await expect(labels.nth(0)).toHaveAttribute('aria-label', 'Page 3A');
  await expect(labels.nth(1)).toHaveAttribute('aria-label', 'Page 4');
  await expect(labels.nth(0)).toContainText('3A.');
  await expect(labels.nth(0)).toContainText('The camera rolls.');
  await expect(labels.nth(1)).toContainText('A boat docks.');
  await page.getByRole('button', { name: 'Export / print' }).last().click();
  await expect(dialog.getByLabel('From page')).toHaveValue('3A');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Export PDF…' }).click();
  await expect(dialog.getByLabel('From page')).toHaveValue('3A');
  await expect(dialog.getByLabel('Through page')).toHaveValue('4');
  const pdf = await extractPdfItems(await downloaded(page, dialog));
  expect(pdf.pages).toBe(2);
  expect(pdf.items.map((item) => item.str).filter((item) => /^(3A|4)\.$/.test(item))).toEqual(['3A.', '4.']);
  const contents = pdf.items.map((item) => item.str).join(' ');
  expect(contents).toContain('The camera rolls.');
  expect(contents).toContain('A boat docks.');
  expect(contents).not.toMatch(/roof leaks|kettle whistles|robin lands/);
});

test('scene ranges export only the selected scenes to PDF and Fountain', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const dialog = await openExport(page, parseFountain(sample));
  await dialog.getByLabel('Export range').selectOption('scenes');
  await dialog.getByLabel('From scene').selectOption({ label: '2 · INT. KITCHEN - DAY' });
  await dialog.getByLabel('Through scene').selectOption({ label: '2A · INT. STUDIO - DAY' });
  await dialog.getByLabel('Include title page').uncheck();
  await expect(dialog.getByLabel('Through scene')).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.screenshot({ path: testInfo.outputPath('scene-range-phone.png') });
  await dialog.getByRole('button', { name: 'Print preview' }).click();
  const preview = page.locator('.preview-pages');
  await expect(preview).toContainText('The camera rolls.');
  await expect(preview).not.toContainText(/roof leaks|boat docks|robin lands/);
  await page.getByRole('button', { name: 'Export PDF…' }).click();
  const pdf = await extractPdfItems(await downloaded(page, dialog));
  expect(pdf.pages).toBe(1);
  const text = pdf.items.map((item) => item.str).join(' ');
  expect(text).toContain('The kettle whistles.');
  expect(text).toContain('The camera rolls.');
  expect(text).not.toMatch(/roof leaks|boat docks|robin lands/);
  await page.getByRole('button', { name: 'Export / print' }).last().click();
  await dialog.getByRole('radio', { name: /Fountain/ }).click();
  await dialog.getByLabel('Export range').selectOption('scenes');
  await dialog.getByLabel('From scene').selectOption({ label: '2A · INT. STUDIO - DAY' });
  const fountain = (await downloaded(page, dialog)).toString();
  expect(fountain).toContain('INT. STUDIO - DAY #2A#');
  expect(fountain).not.toMatch(/kettle whistles|roof leaks|boat docks|robin lands/);
});
