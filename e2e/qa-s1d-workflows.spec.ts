import { readFile } from 'node:fs/promises';
import { expect, test, type Locator, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { createShot, shotProject } from './fixtures/shots';

const button = (page: Page | Locator, name: string) => page.getByRole('button', { name, exact: true });
const inspector = (page: Page) => page.getByRole('region', { name: /^Shot inspector/ });
const summary = (page: Page) => page.locator('.shot-summary');
const tab = async (page: Page, target: Locator) => {
  await expect(target).toBeVisible();
  for (let index = 0; index < 160; index++) {
    if (await target.evaluate(element => document.activeElement === element)) return;
    await page.keyboard.press('Tab');
  }
  await expect(target).toBeFocused();
};
async function command(page: Page, name: string) {
  await page.keyboard.press('Control+p');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await expect(palette.getByRole('combobox')).toBeFocused();
  await page.keyboard.type(name);
  await expect(palette.getByRole('option').filter({ hasText: name })).toBeVisible();
  await page.keyboard.press('Enter');
}

test('director and 1st AD plan overlapping coverage, review, reorder, recover, export and share', async ({ page, browser }, info) => {
  await shotProject(page);
  const line = page.locator('.pm-script:visible .el').filter({ hasText: 'private action' });
  await line.click();
  await page.keyboard.press('Home');
  for (let i = 0; i < 10; i++) await page.keyboard.press('Shift+ArrowRight');
  await button(page, 'Create shot from selection').click();
  const modal = page.getByRole('dialog', { name: 'Create shot from selection' });
  await expect(modal.locator('blockquote')).toHaveText('The camera');
  await expect(modal.getByRole('listitem')).toHaveText('The camera follows a private action.');
  await modal.getByLabel('Title').fill('Master');
  await modal.getByLabel('Size').selectOption('WS');
  await button(modal, 'Save shot').click();
  const details = inspector(page);
  await details.getByLabel('Angle').selectOption('low');
  await details.getByLabel('Movement').selectOption('dolly');
  for (const [label, value] of [['Lens (mm)', '35'], ['Support', 'Dana dolly'], ['Estimated minutes', '0']]) {
    await details.getByLabel(label, { exact: true }).fill(value);
    await details.getByLabel(label, { exact: true }).press('Tab');
    await expect(details.getByLabel(label, { exact: true })).toHaveValue(value);
  }
  await details.getByLabel('Notes', { exact: true }).fill('Hold for two beats');
  await button(page, 'Go to script').click();
  await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe('The camera follows a private action.');
  await createShot(page, 'Insert');
  await button(page, 'Go to script').click();
  await button(page, 'Shots on selection (2)').click();
  await expect(button(page, '1-1 Master')).toBeVisible();
  await expect(button(page, '1-2 Insert')).toBeVisible();
  await button(page, '1-2 Insert').click();
  await expect(summary(page)).toContainText('2 shots · 0 min · 1 unestimated');
  await expect(page.getByRole('row', { name: /Master/ }).getByRole('cell', { name: '0', exact: true })).toBeVisible();
  await expect(page.getByRole('row', { name: /Insert/ }).getByRole('cell', { name: 'Unknown' })).toBeVisible();

  await page.getByRole('row', { name: /Insert/ }).getByRole('img', { name: 'Drag to reorder' })
    .dragTo(page.getByRole('row', { name: /Master/ }).getByRole('cell', { name: 'WS' }));
  await expect(button(page, '1-1 Insert')).toBeVisible();
  await tab(page, button(page, 'Move later'));
  await page.keyboard.press('Enter');
  await expect(button(page, '1-2 Insert')).toBeVisible();
  await expect(page.getByText('Shot moved to position 2.')).toBeAttached();

  const filters = page.locator('.shot-filters');
  await filters.getByLabel('Scene').selectOption({ label: '2 EXT. STREET - NIGHT' });
  await expect(summary(page)).toContainText('0 shots');
  await filters.getByLabel('Scene').selectOption('');
  await filters.getByLabel('Size').selectOption('WS');
  await filters.getByLabel('Equipment').fill('DANA');
  await filters.getByLabel('Search').fill('two beats');
  await expect(summary(page)).toContainText('1 shot · 0 min · 0 unestimated');
  await button(page, '1-1 Master').click();
  const csv = page.waitForEvent('download');
  await button(page, 'Export CSV (1)').click();
  const csvText = await readFile((await (await csv).path())!, 'utf8');
  expect(csvText).toContain('Hold for two beats');
  expect(csvText).toContain('1-1,Master,WS,low,dolly,35');
  expect(csvText).not.toContain('Insert');
  const pdf = page.waitForEvent('download');
  await button(page, 'Export PDF (1)').click();
  expect((await readFile((await (await pdf).path())!)).subarray(0, 5).toString()).toBe('%PDF-');

  await button(page, 'Manage share links').click();
  const share = page.getByRole('dialog', { name: /Share: Shot list/ });
  await expect(share).toContainText('Changes to the shot list appear when the link reloads.');
  await share.getByLabel('Link label').fill('Crew');
  await button(share, 'Create view-only link').click();
  await expect(share.getByLabel('Link Crew')).toBeVisible();
  const guest = await browser.newContext({ viewport: { width: 390, height: 900 } });
  try {
    const publicPage = await guest.newPage();
    await publicPage.goto(await share.getByLabel('Link Crew').inputValue());
    await expect(publicPage.getByRole('heading', { name: /1-1 Master/ })).toBeVisible();
    await expect(publicPage.getByRole('heading', { name: /1-2 Insert/ })).toBeVisible();
    for (const colorScheme of ['light', 'dark'] as const) {
      await publicPage.emulateMedia({ colorScheme });
      await publicPage.reload();
      await expect(publicPage.getByRole('heading', { name: /1-1 Master/ })).toBeVisible();
      await expect(publicPage.locator('html')).toHaveAttribute('data-theme', colorScheme);
      for (const width of [390, 1400]) {
        await publicPage.setViewportSize({ width, height: 900 });
        const result = await new AxeBuilder({ page: publicPage }).analyze();
        expect.soft(result.violations.map(({ id, nodes }) => ({ id, targets: nodes.map(node => node.target) })),
          'Crew share ' + colorScheme + ' at ' + width + 'px').toEqual([]);
        if (width === 390) await publicPage.screenshot({ path: info.outputPath('crew-' + colorScheme + '-390.png') });
      }
    }
  } finally { await guest.close(); }
  await page.keyboard.press('Escape');
  await expect(button(page, 'Manage share links')).toBeFocused();
  await button(page, 'Go to script').click();
  await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe('The camera follows a private action.');
  await page.keyboard.type('The camera stops.');
  await button(page, 'Shot list').click();
  await filters.getByLabel('Needs review').check();
  await expect(summary(page)).toContainText('1 shot');
  await expect(details).toContainText('line edited');
  await button(page, 'Mark reviewed').click();
  await expect(summary(page)).toContainText('0 shots');
  await button(page, 'Delete shot').click();
  await expect(page.getByRole('heading', { name: 'Removed from script' })).toBeVisible();
  await button(page, 'Restore shot').click();
  await expect(details.getByLabel('Notes', { exact: true })).toHaveValue('Hold for two beats');
  await expect(page.getByRole('heading', { name: 'Removed from script' })).toHaveCount(0);
});

test('split selection and notes are shared while row navigation stays local', async ({ page }, info) => {
  await shotProject(page);
  await createShot(page, 'Wide');
  await button(page, 'Go to script').click();
  await createShot(page, 'Detail');
  await button(page, 'Split right').click();
  await expect(inspector(page)).toHaveCount(2);
  const notes = inspector(page).getByRole('textbox', { name: 'Notes' });
  const title = inspector(page).getByRole('textbox', { name: 'Title' });
  await expect(title.nth(0)).toHaveValue('Detail');
  await expect(title.nth(1)).toHaveValue('Detail');
  await notes.nth(0).fill('Pan past the door');
  await expect(notes.nth(1)).toHaveValue('Pan past the door');
  await notes.nth(1).press('Home');
  await page.keyboard.type('Slowly ');
  await expect(notes.nth(0)).toHaveValue('Slowly Pan past the door');
  await button(page, '1-1 Wide').last().click();
  await expect(title.nth(1)).toHaveValue('Wide');
  await expect(title.nth(0)).toHaveValue('Detail');
  await page.screenshot({ path: info.outputPath('split.png') });
  await page.getByRole('tab', { name: 'Coverage', exact: true }).click();
  await expect(inspector(page)).toHaveCount(1);
  await button(page, 'Go to script').click();
  await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe('The camera follows a private action.');
  await expect(title).toHaveValue('Wide');
  await page.screenshot({ path: info.outputPath('script-beside-shots.png') });
});

test('script line backlinks open a shot entity with document and scene links', async ({ page }) => {
  await shotProject(page);
  await createShot(page, 'Insert');
  await button(page, 'Go to script').click();
  await createShot(page, 'Master');
  await button(page, 'Move earlier').click();
  await button(page, 'Go to script').click();
  await page.getByRole('tab', { name: 'Links', exact: true }).click();
  const lineLinks = page.getByRole('region', { name: 'Links on this line' });
  await expect(lineLinks.getByRole('button')).toHaveText(['1-1 Master', '1-2 Insert']);
  await button(lineLinks, '1-1 Master').click();
  await expect(page.getByRole('heading', { name: '1-1 Master', exact: true })).toBeVisible();
  const links = page.locator('.entity-page .link-list');
  await expect(links.getByRole('button', { name: 'Coverage', exact: true })).toBeVisible();
  await expect(links.getByRole('button', { name: /INT. TEST ROOM - DAY/ })).toBeVisible();
  await button(page, 'Open shot inspector').click();
  await expect(inspector(page).getByLabel('Title')).toHaveValue('Master');
});

test('keyboard alone creates, edits, reviews, reorders, recovers, exports and opens share controls', async ({ page }) => {
  await shotProject(page);
  const editor = page.locator('.pm-script:visible');
  await tab(page, editor);
  await page.keyboard.press('Control+Home');
  await page.keyboard.press('ArrowDown');
  await command(page, 'Create shot from selection');
  const dialog = page.getByRole('dialog', { name: 'Create shot from selection' });
  await expect(dialog.getByLabel('Title')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(editor).toBeFocused();
  await command(page, 'Create shot from selection');
  await expect(dialog.getByLabel('Title')).toBeFocused();
  await page.keyboard.type('Keyboard wide');
  await page.keyboard.press('Enter');
  const details = inspector(page);
  await expect(details.getByLabel('Title')).toHaveValue('Keyboard wide');
  await tab(page, details.getByLabel('Notes', { exact: true }));
  await page.keyboard.type('Hold');
  await command(page, 'Reveal shot in script');
  await expect(editor).toBeFocused();
  await command(page, 'Create shot from selection');
  await expect(dialog.getByLabel('Title')).toBeFocused();
  await page.keyboard.type('Keyboard insert');
  await page.keyboard.press('Enter');
  await command(page, 'Move shot earlier');
  await expect(button(page, '1-1 Keyboard insert')).toBeVisible();
  await command(page, 'Mark shot reviewed');
  await command(page, 'Delete shot');
  await command(page, 'Restore shot');
  const csv = page.waitForEvent('download');
  await command(page, 'Export shot CSV');
  expect((await csv).suggestedFilename()).toBe('shots.csv');
  await command(page, 'Manage shot share links');
  await expect(page.getByRole('dialog', { name: /Share: Shot list/ })).toBeVisible();
});

test('light and dark shot views pass asserted axe at desktop and 390 px', async ({ page }, info) => {
  await shotProject(page);
  await createShot(page, 'Coverage master');
  await inspector(page).getByLabel('Notes', { exact: true }).fill('Hold until the door closes.');
  for (const theme of ['light', 'dark']) {
    if (await page.locator('html').getAttribute('data-theme') !== theme) await command(page, 'Toggle light/dark theme');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    for (const width of [1400, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.screenshot({ path: info.outputPath(`${theme}-${width}.png`) });
      if (width === 390) {
        await inspector(page).scrollIntoViewIfNeeded();
        await page.screenshot({ path: info.outputPath(`${theme}-390-inspector.png`) });
        for (const name of ['Go to script', 'Export CSV (1)']) {
          expect.soft((await button(page, name).boundingBox())?.height).toBeGreaterThanOrEqual(44);
        }
      }
      const result = await new AxeBuilder({ page }).include('.shot-list').analyze();
      expect.soft(result.violations.map(({ id, nodes }) => ({ id, targets: nodes.map(node => node.target) })), `${theme} at ${width}px`).toEqual([]);
    }
  }
});

test('closing the inspector returns keyboard focus to the selected shot row', async ({ page }) => {
  await shotProject(page);
  await createShot(page, 'Focus test');
  const row = button(page, '1-1 Focus test');
  await row.click();
  await tab(page, button(page, 'Close inspector'));
  await page.keyboard.press('Enter');
  await expect(inspector(page)).toHaveCount(0);
  await expect(row).toBeFocused({ timeout: 2000 });
});

test('a 390 px touch user can select a shot and find recovery actions', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, hasTouch: true });
  try {
    const page = await ctx.newPage();
    await shotProject(page);
    await createShot(page, 'Touchable coverage');
    await page.setViewportSize({ width: 390, height: 900 });
    await button(page, 'Close inspector').tap();
    await button(page, '1-1 Touchable coverage').tap();
    await expect(inspector(page).getByLabel('Title')).toHaveValue('Touchable coverage');
    await button(page, 'Delete shot').tap();
    await button(page, 'Restore shot').tap();
    await expect(page.getByRole('heading', { name: 'Removed from script' })).toHaveCount(0);
  } finally { await ctx.close(); }
});

test('splitting a filtered list preserves the working filter in the new pane', async ({ page }) => {
  await shotProject(page);
  await createShot(page, 'Wide');
  await button(page, 'Go to script').click();
  await createShot(page, 'Detail');
  await page.locator('.shot-filters').getByLabel('Search').fill('Detail');
  await expect(summary(page)).toContainText('1 shot');
  await button(page, 'Split right').click();
  await expect(inspector(page)).toHaveCount(2);
  await expect(summary(page).nth(1)).toContainText('1 shot', { timeout: 2000 });
});

test('the Unknown estimate stays readable on one line at 390 px', async ({ page }) => {
  await shotProject(page);
  await createShot(page, 'Coverage master');
  await page.setViewportSize({ width: 390, height: 900 });
  const estimate = page.getByRole('cell', { name: 'Unknown', exact: true });
  const lines = await estimate.evaluate(cell => {
    const text = document.createRange();
    text.selectNodeContents(cell);
    return text.getClientRects().length;
  });
  expect(lines).toBe(1);
});
