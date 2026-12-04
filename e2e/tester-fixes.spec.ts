import { test, expect, type Page } from '@playwright/test';
import { asAdmin } from './helpers';
async function fixture(page: Page, count = 3) {
  await asAdmin(page);
  const { project } = await (
    await page.request.post('/api/projects', {
      data: { name: `Tester fixes ${Date.now()}` },
    })
  ).json();
  const text = Array.from({ length: count }, (_, i) => `INT. ROOM ${i + 1} - DAY\n\nMaya is running.  She stops.\n\nMAYA\nRoom ${i + 1}.\n`).join('\n');
  const imp = await (
    await page.request.post(`/api/projects/${project.id}/import`, {
      multipart: {
        file: {
          name: 'Scenes.fountain',
          mimeType: 'text/plain',
          buffer: Buffer.from(text),
        },
      },
    })
  ).json();
  await page.goto(`/p/${project.id}/d/${imp.document.id}`);
  await expect(page.locator('.pm-script:visible .el-scene')).toHaveCount(count);
  return { projectId: project.id, docId: imp.document.id };
}
test('index card drop directly onto a synopsis supports immediate keyboard undo', async ({ page }) => {
  await fixture(page, 4);
  await page.getByRole('button', { name: 'Index cards', exact: true }).click();
  const cards = page.locator('.cards-grid .index-card[draggable=true]');
  await expect(cards).toHaveCount(4);
  const headings = () => cards.locator('[data-tooltip="Double-click to edit heading"]').allTextContents();
  const before = await headings();
  await cards.nth(2).dragTo(cards.nth(0).getByRole('textbox', { name: 'Synopsis' }));
  await expect.poll(headings).not.toEqual(before);
  await page.keyboard.press('Control+z');
  await expect.poll(headings).toEqual(before);
});

test('index cards undo repeated moves beside an open screenplay', async ({ page }) => {
  await fixture(page, 4);
  await page.getByRole('button', { name: 'Open cards beside this script' }).click();
  const cards = page.locator('.cards-grid .index-card[draggable=true]');
  await expect(cards).toHaveCount(4);
  const headings = () => cards.locator('[data-tooltip="Double-click to edit heading"]').allTextContents();
  const original = await headings();
  await cards.nth(2).dragTo(cards.nth(0));
  await expect.poll(headings).not.toEqual(original);
  const first = await headings();
  await cards.nth(3).dragTo(cards.nth(1));
  await expect.poll(headings).not.toEqual(first);
  await page.keyboard.press('Control+z');
  await expect.poll(headings).toEqual(first);
  await page.keyboard.press('Control+z');
  await expect.poll(headings).toEqual(original);
  await page.keyboard.press('Control+Shift+z');
  await expect.poll(headings).toEqual(first);
  await page.getByRole('button', { name: 'Undo card change' }).click();
  await expect.poll(headings).toEqual(original);
});

test('card keyboard undo targets the cards script after editing another document', async ({ page }) => {
  const f = await fixture(page, 4);
  await page.getByRole('button', { name: 'Index cards', exact: true }).click();
  const cards = page.locator('.cards-grid .index-card[draggable=true]');
  await expect(cards).toHaveCount(4);
  const headings = () => cards.locator('[data-tooltip="Double-click to edit heading"]').allTextContents();
  const original = await headings();
  const imp = await (
    await page.request.post(`/api/projects/${f.projectId}/import`, {
      multipart: { file: { name: 'Other.fountain', mimeType: 'text/plain', buffer: Buffer.from('INT. OTHER - DAY\n\nOther action.') } },
    })
  ).json();
  await page.goto(`/p/${f.projectId}/d/${imp.document.id}`);
  await page.locator('.pm-script:visible').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Another sentence.');
  await page.getByRole('tab', { name: 'Cards: Scenes', exact: true }).click();
  await cards.nth(2).dragTo(cards.nth(0));
  await expect.poll(headings).not.toEqual(original);
  await page.keyboard.press('Control+z');
  await expect.poll(headings).toEqual(original);
});

test('card-only reorder supports separate keyboard undo and redo, and both long panes scroll', async ({ page }) => {
  await fixture(page, 36);
  await page.getByRole('button', { name: 'Index cards', exact: true }).click();
  const cards = page.locator('.cards-grid .index-card[draggable=true]');
  await expect(cards).toHaveCount(36);
  // Close the hidden editor: card history must work without an editor plugin mounted.
  const scriptTab = page.getByRole('tab', { name: 'Scenes', exact: true });
  await scriptTab.locator('.tab-close').click();
  const headings = () => cards.locator('[data-tooltip="Double-click to edit heading"]').allTextContents();
  const before = await headings();
  await cards.nth(2).dragTo(cards.nth(0));
  await expect.poll(headings).not.toEqual(before);
  await page.locator('.view-header .title').filter({ hasText: 'Index cards' }).click();
  await page.keyboard.press('Control+z');
  await expect.poll(headings).toEqual(before);
  await page.keyboard.press('Control+Shift+z');
  await expect.poll(headings).not.toEqual(before);
  await page.getByRole('button', { name: 'Undo card change' }).click();
  await expect.poll(headings).toEqual(before);
  const body = page.locator('.cards-grid').locator('..');
  const b = await body.boundingBox();
  await page.mouse.move(b!.x + 60, b!.y + 100);
  await page.mouse.wheel(0, 900);
  await expect.poll(() => body.evaluate((e) => e.scrollTop)).toBeGreaterThan(100);
  await page.getByRole('tab', { name: 'Checks', exact: true }).click();
  const side = page.getByRole('complementary', { name: 'Right sidebar' }).locator('.sidebar-body');
  await expect(page.locator('.issue')).toHaveCount(36);
  const sb = await side.boundingBox();
  await page.mouse.move(sb!.x + 100, sb!.y + 100);
  await page.mouse.wheel(0, 900);
  await expect.poll(() => side.evaluate((e) => e.scrollTop)).toBeGreaterThan(100);
  await side.evaluate((e) => (e.scrollTop = 0));
  await page.locator('.issue').first().click();
  await expect(page.locator('.pm-script:visible')).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.getSelection()?.anchorNode?.parentElement?.closest('.el')?.textContent)).toContain('Maya is running');
  await page.getByRole('button', { name: /Tense \(/ }).click();
  await page.locator('.issue').first().getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page.locator('.pm-script:visible .el-action').first()).toContainText('Maya runs.');
});
test('automatic records default on and actor metadata survives reload', async ({ page }) => {
  await fixture(page);
  await page
    .getByRole('button', {
      name: 'Characters & locations database',
      exact: true,
    })
    .click();
  await expect(page.getByLabel('Automatically add characters and locations from scripts')).toBeChecked();
  const actor = page.getByLabel('MAYA actor', { exact: true });
  await expect(actor).toBeVisible({ timeout: 15000 });
  await actor.fill('Avery Stone');
  await actor.press('Tab');
  await expect(page.getByText('Saved & synced')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('MAYA actor', { exact: true })).toHaveValue('Avery Stone');
  await page.getByRole('button', { name: /Locations \(/ }).click();
  await expect(page.getByRole('cell').filter({ has: page.locator('input[value="ROOM 3"]') })).toBeVisible();
  await page.getByLabel('Automatically add characters and locations from scripts').uncheck();
  await page.reload();
  await expect(page.getByLabel('Automatically add characters and locations from scripts')).not.toBeChecked();
});
test('graph nodes drag, pin, open matching records, filter locally, and update from another browser', async ({ page, browser }) => {
  const f = await fixture(page);
  await page.getByRole('button', { name: 'Graph view', exact: true }).click();
  const node = page.getByRole('button', {
    name: 'character MAYA',
    exact: true,
  });
  await expect(node).toBeVisible();
  await page.waitForTimeout(1600);
  const pos = await node.boundingBox();
  await page.mouse.move(pos!.x + pos!.width / 2, pos!.y + pos!.height / 2);
  await page.mouse.down();
  await page.mouse.move(pos!.x + pos!.width / 2 + 100, pos!.y + pos!.height / 2 + 60, { steps: 10 });
  const moved = await node.boundingBox();
  expect(moved!.x - pos!.x).toBeGreaterThan(60);
  await page.mouse.up();
  await expect(page.locator('.graph-panel')).toBeVisible();
  await node.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Pin position', exact: true }).click();
  await expect(node).toHaveAttribute('data-pinned', 'true');
  await node.click();
  await expect(page.getByLabel('Search records')).toHaveValue('MAYA');
  await expect(page.getByLabel('MAYA actor')).toBeVisible();
  await page.getByRole('button', { name: 'Graph view', exact: true }).click();
  await page.getByRole('button', { name: 'Graph settings', exact: true }).click();
  await page.getByLabel('Search graph', { exact: true }).fill('type:character');
  await expect(page.locator('[data-node-id]')).toHaveCount(1);
  await page.getByLabel('Search graph', { exact: true }).fill('');
  await page.getByLabel('Local graph center').selectOption('character:MAYA');
  await expect(page.locator('[data-node-id^="location:"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Global graph', exact: true }).click();
  await page.getByRole('button', { name: 'Close graph settings' }).click();
  const other = await browser.newContext({
    storageState: await page.context().storageState(),
  });
  const editor = await other.newPage();
  await editor.goto(`/p/${f.projectId}/d/${f.docId}`);
  await editor.locator('.pm-script:visible .el-scene').first().click();
  await editor.keyboard.press('Home');
  await editor.keyboard.press('Shift+End');
  await editor.keyboard.type('EXT. OBSERVATORY - NIGHT');
  await expect(page.getByRole('button', { name: 'location OBSERVATORY', exact: true })).toBeVisible({ timeout: 15000 });
  await other.close();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Graph settings', exact: true }).click();
  await expect(page.getByLabel('Search graph', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  expect(errors).toEqual([]);
});
