import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { asAdmin } from './helpers';

async function project(page: Page, name: string) {
  const response = await page.request.post('/api/projects', { data: { name } });
  expect(response.ok()).toBe(true);
  return (await response.json()).project.id as string;
}

async function document(page: Page, pid: string, kind: 'script' | 'notes' | 'mindmap', name: string, content?: string) {
  const response = await page.request.post(`/api/projects/${pid}/docs`, { data: { kind, name, content } });
  expect(response.ok()).toBe(true);
  return (await response.json()).document.id as string;
}

test('catalog discovery releases the previous project and its unloaded script on project switch', async ({ page }) => {
  await asAdmin(page);
  const a = await project(page, 'Catalog Alpha');
  const b = await project(page, 'Catalog Beta');
  const script = await document(page, a, 'script', 'Alpha script');
  const refs = (name: string) => page.evaluate(key =>
    (window as Window & { __inkConns?: Map<string, { refs: number }> }).__inkConns?.get(key)?.refs ?? 0,
  name);
  await page.goto(`/p/${a}`);
  await expect.poll(() => refs(`doc:${script}`)).toBe(1);
  await expect.poll(() => refs(`project:${a}`)).toBeGreaterThan(0);
  await page.getByRole('complementary', { name: 'Left sidebar' }).getByRole('button', { name: 'All projects' }).click();
  await page.getByRole('button', { name: 'Open project Catalog Beta' }).click();
  await expect.poll(() => refs(`project:${b}`)).toBeGreaterThan(0);
  await expect.poll(() => refs(`project:${a}`)).toBe(0);
  await expect.poll(() => refs(`doc:${script}`)).toBe(0);
});

test('renaming a link target preserves the note source and unresolved links in Markdown export', async ({ page }) => {
  await asAdmin(page);
  const pid = await project(page, 'Wikilink roundtrip');
  const target = await document(page, pid, 'notes', 'Destination');
  const source = 'See [[Destination|the destination]] and [[Missing]].';
  const linker = await document(page, pid, 'notes', 'Linker', source);
  const url = `/p/${pid}/d/${linker}`;
  await page.goto(url);
  await expect(page.locator('.md-preview a.wikilink:not(.missing)')).toHaveText('the destination');
  await expect(page.locator('.md-preview a.wikilink.missing')).toHaveText('Missing');
  expect((await page.request.patch(`/api/docs/${target}`, { data: { name: 'Renamed' } })).ok()).toBe(true);
  await page.reload();
  await expect(page.locator('.cm-content')).toHaveText(source);
  await expect(page.locator('.md-preview a.wikilink.missing')).toHaveText(['the destination', 'Missing']);
  await page.getByRole('button', { name: 'Export / print' }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('dialog').getByRole('button', { name: 'Export', exact: true }).click(),
  ]);
  expect(await readFile((await download.path())!, 'utf8')).toBe(source);
});

test('mind map edits persist when the view is reopened', async ({ page }) => {
  await asAdmin(page);
  const pid = await project(page, 'Mind map save');
  const id = await document(page, pid, 'mindmap', 'Plot map');
  await page.goto(`/p/${pid}/d/${id}`);
  const root = page.locator('[data-node="root"]');
  await root.focus();
  await page.getByRole('button', { name: 'Child', exact: true }).click();
  const child = page.getByRole('button', { name: 'New idea' }).locator('[contenteditable]');
  await child.fill('Bridge collapses');
  await child.press('Enter');
  await expect(page.getByRole('button', { name: 'Bridge collapses' })).toBeVisible();
  await expect(page.getByText('Saved & synced')).toBeVisible();
  await page.getByRole('tab', { name: 'Plot map' }).locator('.tab-close').click();
  await page.getByRole('treeitem').filter({ hasText: 'Plot map' }).click();
  await expect(page.getByRole('button', { name: 'Bridge collapses' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Bridge collapses' })).toBeVisible();
});
