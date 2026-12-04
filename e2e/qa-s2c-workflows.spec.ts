import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { newUserContext } from './helpers';
import { createShot, shotProject } from './fixtures/shots';

const button = (page: Page | Locator, name: string) => page.getByRole('button', { name, exact: true });
const script = (page: Page) => page.locator('.pm-script:visible');
const inspector = (page: Page | Locator) => page.getByRole('region', { name: 'Shot inspector' });
const summary = (page: Page | Locator) => page.locator('.shot-summary');
const selection = (page: Page) => page.evaluate(() => getSelection()?.toString() || '');

async function command(page: Page, name: string) {
  await page.keyboard.press('Control+p');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await expect(palette.getByRole('combobox')).toBeFocused();
  await page.keyboard.type(name);
  await expect(palette.getByRole('option').filter({ hasText: name }).first()).toBeVisible();
  await page.keyboard.press('Enter');
}

const tabTo = async (page: Page, target: Locator) => {
  await expect(target).toBeVisible();
  for (let index = 0; index < 200; index++) {
    if (await target.evaluate(element => document.activeElement === element)) return;
    await page.keyboard.press('Tab');
  }
  await expect(target).toBeFocused();
};

/** Elements inside the shot view that are cut off by their own box or by the pane. */
async function clipped(page: Page) {
  return page.locator('.shot-list').evaluateAll(lists => lists.flatMap(list => {
    const pane = list.getBoundingClientRect();
    return [...list.querySelectorAll<HTMLElement>('button, label, select, input, h1, h2, .shot-summary, td, th')]
      .filter(element => element.getClientRects().length && getComputedStyle(element).visibility !== 'hidden' && !element.closest('.shot-rows table'))
      .filter(element => {
        const box = element.getBoundingClientRect();
        const overflow = element.scrollWidth > element.clientWidth + 1 && !['INPUT', 'SELECT', 'TD', 'TH'].includes(element.tagName) &&
          getComputedStyle(element).overflowX !== 'visible';
        return box.right > pane.right + 1 || box.left < pane.left - 1 || overflow;
      })
      .map(element => element.tagName + ' ' + (element.textContent || element.getAttribute('aria-label') || '').trim().slice(0, 40));
  }));
}

async function unknownLineCounts(page: Page) {
  return page.locator('.shot-list:visible td.shot-estimate').evaluateAll(cells =>
    cells.filter(cell => cell.textContent?.trim() === 'Unknown').map(cell => {
      const range = document.createRange();
      range.selectNodeContents(cell);
      return range.getClientRects().length;
    }),
  );
}

test('director plans, writer revises, 1st AD reviews the baseline beside the script and schedules', async ({ page }, info) => {
  await shotProject(page);
  // Director: two shots in scene 1 (one 12 min, one 0 min — distinct from unknown!), one unestimated in scene 2.
  await createShot(page, 'Master');
  await inspector(page).getByLabel('Estimated minutes', { exact: true }).fill('12');
  await inspector(page).getByLabel('Estimated minutes', { exact: true }).press('Enter');
  await button(page, 'Go to script').click();
  await createShot(page, 'Insert');
  await inspector(page).getByLabel('Estimated minutes', { exact: true }).fill('0');
  await inspector(page).getByLabel('Estimated minutes', { exact: true }).press('Enter');
  await button(page, 'Go to script').click();
  await createShot(page, 'Car away', 'A car leaves');
  await expect(summary(page)).toContainText('3 shots · 12 min · 1 unestimated');
  await expect(page.getByRole('cell', { name: '0', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Unknown', exact: true })).toBeVisible();

  // Reorder Insert earlier than Master, then move back.
  await button(page, '1-2 Insert').click();
  await button(page, 'Move earlier').click();
  await expect(button(page, '1-1 Insert')).toBeVisible();
  await expect(button(page, '1-2 Master')).toBeVisible();
  await button(page, 'Move later').click();
  await expect(button(page, '1-1 Master')).toBeVisible();

  // Put the shot list beside the script, then revise the covered line in the script pane.
  await button(page, 'Split right').click();
  await expect(page.locator('.shot-list:visible')).toHaveCount(2);
  await page.getByRole('tab', { name: 'Coverage', exact: true }).first().click();
  await expect(page.locator('.shot-list:visible')).toHaveCount(1);
  await script(page).locator('.el').filter({ hasText: 'private action' }).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Then it stops.');
  const right = page.locator('.shot-list:visible');
  await expect(right.getByRole('cell', { name: 'Needs review' })).toHaveCount(2);

  // 1st AD: walk the review queue and read the baseline next to the current line.
  await right.locator('.shot-filters').getByLabel('Needs review').check();
  await expect(right.locator('.shot-summary')).toContainText('2 shots');
  await button(right, '1-1 Master').click();
  const detail = right.getByRole('region', { name: /Shot inspector/ });
  await expect(detail.locator('.shot-line-changes')).toContainText('Last reviewed line');
  await expect(detail.locator('.shot-line-changes dd').first()).toHaveText('The camera follows a private action.');
  await expect(detail.locator('.shot-line-changes dd').nth(1)).toHaveText('The camera follows a private action. Then it stops.');
  await page.screenshot({ path: info.outputPath('review-baseline-split.png') });
  await button(detail, 'Go to script').click();
  await expect.poll(() => selection(page)).toBe('The camera follows a private action. Then it stops.');
  // The shot list beside the script keeps its selection when Go to script moves focus.
  await expect(detail.getByLabel('Title')).toHaveValue('Master');
  await button(detail, 'Mark reviewed').click();
  await expect(right.locator('.shot-summary')).toContainText(/1 shots?/);
  await button(right, '1-2 Insert').click();
  await button(right.getByRole('region', { name: /Shot inspector/ }), 'Mark reviewed').click();
  await expect(right.getByText('No shots match these filters.')).toBeVisible();
  await button(right, 'Clear filters').click();
  await expect(right.locator('.shot-filters').getByLabel('Search')).toBeFocused();
  await expect(right.locator('.shot-summary')).toContainText('3 shots · 12 min · 1 unestimated');
  await expect(right.getByRole('cell', { name: 'Needs review' })).toHaveCount(0);

  // Scheduling by scene: the 1st AD filters scene 2 and exports exactly that.
  await right.locator('.shot-filters').getByLabel('Scene').selectOption({ label: '2 EXT. STREET - NIGHT' });
  await expect(right.locator('.shot-summary')).toContainText(/1 shots? · 0 min · 1 unestimated/);
  const download = page.waitForEvent('download');
  await button(right, 'Export CSV (1)').click();
  const fs = await import('node:fs/promises');
  const csv = await fs.readFile((await (await download).path())!, 'utf8');
  expect(csv).toContain('Car away');
  expect(csv).not.toContain('Master');
  await page.screenshot({ path: info.outputPath('ad-scene-filter.png') });
});

test('review baseline shows prior line text beside Source unavailable when a covered line is removed', async ({ page }) => {
  await shotProject(page);
  await createShot(page, 'Removed line shot');
  await button(page, 'Go to script').click();
  await script(page).locator('.el').filter({ hasText: 'private action' }).click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await button(page, 'Shot list').click();
  await expect(page.getByRole('heading', { name: 'Removed from script' })).toBeVisible();
  await button(page, '1-1 Removed line shot').click();
  const detail = inspector(page);
  await expect(detail).toContainText('One or more source lines are unavailable.');
  await expect(detail.locator('.shot-line-changes dd').first()).toHaveText('The camera follows a private action.');
  await expect(detail.locator('.shot-line-changes dd').nth(1)).toHaveText('Source unavailable');
});

test('split panes preserve working filters and selection, keep navigation/filters pane-local and notes live', async ({ page }) => {
  await shotProject(page);
  await createShot(page, 'Master');
  await button(page, 'Go to script').click();
  await createShot(page, 'Car away', 'A car leaves');
  await page.locator('.shot-filters').getByLabel('Scene').selectOption({ label: '2 EXT. STREET - NIGHT' });
  await expect(summary(page)).toContainText(/1 shots?/);
  await button(page, '2-1 Car away').click();

  // Split right must preserve both the active filter AND the selected shot in the new pane.
  await button(page, 'Split right').click();
  const panes = page.locator('.shot-list:visible');
  await expect(panes).toHaveCount(2);
  const left = panes.nth(0);
  const right = panes.nth(1);
  await expect(right.locator('.shot-filters').getByLabel('Scene')).toHaveValue(
    await left.locator('.shot-filters').getByLabel('Scene').inputValue(),
  );
  await expect(right.getByRole('region', { name: /Shot inspector/ }).getByLabel('Title')).toHaveValue('Car away');

  // Notes stay live across both panes.
  const leftNotes = left.getByRole('region', { name: /Shot inspector/ }).getByLabel('Notes');
  const rightNotes = right.getByRole('region', { name: /Shot inspector/ }).getByLabel('Notes');
  await leftNotes.fill('Track left with the hood.');
  await expect(rightNotes).toHaveValue('Track left with the hood.');

  // Changing filters and selection in the right pane stays pane-local.
  await right.locator('.shot-filters').getByLabel('Scene').selectOption('');
  await expect(right.locator('.shot-summary')).toContainText('2 shots');
  await expect(left.locator('.shot-summary')).toContainText(/1 shots?/);
  await button(right, '1-1 Master').click();
  await expect(right.getByRole('region', { name: /Shot inspector/ }).getByLabel('Title')).toHaveValue('Master');
  await expect(left.getByRole('region', { name: /Shot inspector/ }).getByLabel('Title')).toHaveValue('Car away');
});

test('Go to script reopens a closed script tab and selects every covered line', async ({ page }) => {
  await shotProject(page);
  await page.locator('.pm-script:visible .el').filter({ hasText: 'INT. TEST ROOM' }).click();
  await page.keyboard.press('Home');
  await script(page).locator('.el').filter({ hasText: 'private action' }).click({ modifiers: ['Shift'] });
  await page.keyboard.press('Shift+End');
  await button(page, 'Create shot from selection').click();
  const dialog = page.getByRole('dialog', { name: 'Create shot from selection' });
  await dialog.getByLabel('Title').fill('Two lines');
  await button(dialog, 'Save shot').click();
  await expect(inspector(page).getByLabel('Title')).toHaveValue('Two lines');
  // Close the script tab so only the shot list remains.
  await page.getByRole('tab', { name: 'Coverage', exact: true }).focus();
  await page.keyboard.press('Delete');
  await expect(page.getByRole('tab', { name: 'Coverage', exact: true })).toHaveCount(0);
  await expect(script(page)).toHaveCount(0);
  await page.getByRole('tab', { name: 'Shot list' }).click();
  await button(page, 'Go to script').click();
  await expect(script(page)).toBeVisible();
  await expect.poll(() => selection(page)).toMatch(/^INT\. TEST ROOM - DAY\s+The camera follows a private action\.$/);
});

test('a narrow split keeps toolbar, filters, Unknown estimate and inspector inside each pane in both themes', async ({ page }, info) => {
  await shotProject(page);
  await createShot(page, 'A deliberately long shot title for narrow panes');
  await inspector(page).getByLabel('Support', { exact: true }).fill('Dana dolly with a long rig description');
  await inspector(page).getByLabel('Support', { exact: true }).press('Enter');
  await button(page, 'Split right').click();
  await expect(page.locator('.shot-list')).toHaveCount(2);
  // Collapse sidebars at narrow split widths so panes reflect real split editing space.
  await page.keyboard.press('Control+\\');
  await page.keyboard.press('Control+Shift+\\');
  for (const theme of ['light', 'dark']) {
    if (await page.locator('html').getAttribute('data-theme') !== theme) await command(page, 'Toggle light/dark theme');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    for (const width of [1400, 1024, 800]) {
      await page.setViewportSize({ width, height: 900 });
      await page.screenshot({ path: info.outputPath(`split-${theme}-${width}.png`) });
      expect.soft(await clipped(page), `${theme} split at ${width}px`).toEqual([]);
      expect.soft(await unknownLineCounts(page), `${theme} split at ${width}px: Unknown wrapped`).toEqual([1, 1]);
      if (width === 1024) {
        const hidden = await page.locator('.shot-list:visible .shot-rows').evaluateAll(areas => areas.map(area => {
          const status = [...area.querySelectorAll('th')].find(th => th.textContent === 'Status');
          return !!status && status.getBoundingClientRect().right > area.getBoundingClientRect().right + 1;
        }));
        expect.soft(hidden, `${theme} split at 1024px: Status column off-screen`).toEqual(hidden.map(() => false));
      }
      const result = await new AxeBuilder({ page }).include('.shot-list').analyze();
      expect.soft(result.violations.map(({ id, nodes }) => ({ id, targets: nodes.map(node => node.target) })), `${theme} split at ${width}`).toEqual([]);
    }
  }
});

test('390 px: single-pane shot list, Unknown estimate, touch targets, inspector and filters fit and pass axe in both themes', async ({ page }, info) => {
  await shotProject(page);
  await createShot(page, 'Mobile coverage with a long title');
  await page.setViewportSize({ width: 390, height: 844 });
  for (const theme of ['light', 'dark']) {
    if (await page.locator('html').getAttribute('data-theme') !== theme) await command(page, 'Toggle light/dark theme');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await page.screenshot({ path: info.outputPath(`mobile-${theme}.png`), fullPage: true });
    expect.soft(await clipped(page), `${theme} at 390px`).toEqual([]);
    expect.soft(await unknownLineCounts(page), `${theme} at 390px: Unknown wrapped`).toEqual([1]);
    const minTarget = await page.locator('.shot-list:visible .shot-toolbar .btn, .shot-list:visible .shot-inspector .btn')
      .evaluateAll(buttons => Math.min(...buttons.map(el => el.getBoundingClientRect().height)));
    expect.soft(minTarget, `${theme} at 390px: touch target height`).toBeGreaterThanOrEqual(44);
    const overflowX = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect.soft(overflowX, 'page scrolls sideways').toBeLessThanOrEqual(0);
    const result = await new AxeBuilder({ page }).include('.shot-list').analyze();
    expect.soft(result.violations.map(({ id, nodes }) => ({ id, targets: nodes.map(node => node.target) })), `${theme} at 390`).toEqual([]);
  }
});

test('keyboard-only: filter, clear, open, validate estimate and lens keeping prior values, close inspector, axe clean', async ({ page }) => {
  await shotProject(page);
  await createShot(page, 'Keyboard master');
  const minutes = inspector(page).getByLabel('Estimated minutes', { exact: true });
  const lens = inspector(page).getByLabel('Lens (mm)', { exact: true });
  await minutes.fill('15');
  await minutes.press('Enter');
  await lens.fill('35');
  await lens.press('Enter');
  await button(page, 'Close inspector').click();

  const search = page.locator('.shot-filters').getByLabel('Search');
  await tabTo(page, search);
  await page.keyboard.type('nothing matches this');
  await expect(page.getByText('No shots match these filters.')).toBeVisible();
  await tabTo(page, button(page, 'Clear filters'));
  await page.keyboard.press('Enter');
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('');

  await tabTo(page, button(page, '1-1 Keyboard master'));
  await page.keyboard.press('Enter');
  await tabTo(page, minutes);
  await page.keyboard.press('Control+a');
  await page.keyboard.type('2.5');
  await page.keyboard.press('Enter');
  await expect(minutes.locator('..').getByRole('alert')).toHaveText('Enter a whole number from 0 to 1440.');
  await expect(minutes).toHaveValue('15');

  await tabTo(page, lens);
  await page.keyboard.press('Control+a');
  await page.keyboard.type('-5');
  await page.keyboard.press('Enter');
  await expect(lens.locator('..').getByRole('alert')).toHaveText('Enter a number from 1 to 2000.');
  await expect(lens).toHaveValue('35');

  const result = await new AxeBuilder({ page }).include('.shot-list').analyze();
  expect.soft(result.violations.map(({ id, nodes }) => ({ id, targets: nodes.map(node => node.target) }))).toEqual([]);
  await tabTo(page, button(page, 'Close inspector'));
  await page.keyboard.press('Enter');
  await expect(button(page, '1-1 Keyboard master')).toBeFocused();
});

test('graph shows only active shots and its Open action opens the shot entity and inspector', async ({ page }, info) => {
  await shotProject(page);
  await createShot(page, 'Graph master');
  await button(page, 'Go to script').click();
  await createShot(page, 'Graph deleted');
  await button(page, 'Delete shot').click();
  await expect(page.getByRole('heading', { name: 'Removed from script' })).toBeVisible();
  await page.getByRole('button', { name: 'Graph view', exact: true }).click();
  await expect(page.getByRole('button', { name: /shot .*Graph master/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /shot .*Graph deleted/ })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('graph.png') });
  await page.getByRole('button', { name: /shot .*Graph master/ }).focus();
  // builder: Space selects a graph node to show Node details (Enter now opens the shot entity directly via open()).
  await page.keyboard.press('Space');
  const details = page.getByRole('complementary', { name: 'Node details' });
  await expect(details).toContainText('INT. TEST ROOM - DAY');
  // Clicking Open in the node details panel should open the shot entity page.
  await button(details, 'Open').click();
  const open = button(page, 'Open shot inspector');
  await expect(open).toBeVisible();
  await open.focus();
  await page.keyboard.press('Enter');
  await expect(inspector(page).getByLabel('Title')).toHaveValue('Graph master');
});

test('backlinks follow deletion, open the shot entity and inspector, and jump back to script', async ({ page }) => {
  await shotProject(page);
  await createShot(page, 'Backlink master');
  await button(page, 'Go to script').click();
  await createShot(page, 'Backlink deleted');
  await button(page, 'Delete shot').click();
  await page.getByRole('tab', { name: 'Coverage', exact: true }).click();
  await script(page).locator('.el').filter({ hasText: 'private action' }).click();
  await page.getByRole('tab', { name: 'Links', exact: true }).click();
  const lineLinks = page.getByRole('region', { name: 'Links on this line' });
  await expect(lineLinks.getByRole('button')).toHaveText(['1-1 Backlink master']);
  await lineLinks.getByRole('button', { name: '1-1 Backlink master' }).click();
  const open = button(page, 'Open shot inspector');
  await expect(open).toBeVisible();
  await open.click();
  await expect(inspector(page).getByLabel('Title')).toHaveValue('Backlink master');
  await button(page, 'Go to script').click();
  await expect.poll(() => selection(page)).toBe('The camera follows a private action.');
});

test('shot entity tab displays a human-readable shot title instead of raw composite IDs', async ({ page }) => {
  await shotProject(page);
  await createShot(page, 'Readable tab');
  await button(page, 'Go to script').click();
  await page.getByRole('tab', { name: 'Links', exact: true }).click();
  await page.getByRole('region', { name: 'Links on this line' }).getByRole('button', { name: '1-1 Readable tab' }).click();
  await expect(button(page, 'Open shot inspector')).toBeVisible();
  const entityTab = page.getByRole('tablist', { name: 'Open documents' }).getByRole('tab', { selected: true });
  await expect(entityTab).toContainText('Readable tab');
});

test('viewer sees read-only shots and passes axe', async ({ page, browser }) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Seen by viewer');
  await inspector(page).getByLabel('Estimated minutes', { exact: true }).fill('10');
  await inspector(page).getByLabel('Estimated minutes', { exact: true }).press('Enter');
  const email = 'qa-s2c-' + crypto.randomUUID() + '@example.com';
  const { ctx, page: viewer } = await newUserContext(browser, 'Viewer', email);
  try {
    expect((await page.request.post('/api/projects/' + projectId + '/members', { data: { email, role: 'viewer' } })).ok()).toBe(true);
    await viewer.goto('/p/' + projectId + '/d/' + docId);
    await expect(viewer.locator('.pm-script:visible')).toContainText('private action');
    await button(viewer, 'Shot list').click();
    await expect(button(viewer, '1-1 Seen by viewer')).toBeVisible();
    await button(viewer, '1-1 Seen by viewer').click();
    const detail = inspector(viewer);
    await expect(detail).toContainText('Seen by viewer');
    await expect(detail.getByRole('textbox')).toHaveCount(0);
    await expect(button(viewer, 'Delete shot')).toHaveCount(0);
    await expect(button(viewer, 'Manage share links')).toHaveCount(0);
    await expect(detail).toContainText('10 min');
    const result = await new AxeBuilder({ page: viewer }).include('.shot-list').analyze();
    expect(result.violations.map(({ id }) => id)).toEqual([]);
  } finally { await ctx.close(); }
});

test('viewer empty state does not instruct read-only users to create shots', async ({ page, browser }, info) => {
  const { projectId, docId } = await shotProject(page);
  const email = 'qa-s2c-' + crypto.randomUUID() + '@example.com';
  const { ctx, page: viewer } = await newUserContext(browser, 'Viewer', email);
  try {
    expect((await page.request.post('/api/projects/' + projectId + '/members', { data: { email, role: 'viewer' } })).ok()).toBe(true);
    await viewer.goto('/p/' + projectId + '/d/' + docId);
    await expect(viewer.locator('.pm-script:visible')).toContainText('private action');
    await button(viewer, 'Shot list').click();
    await expect(viewer.getByRole('heading', { name: 'Shot list', exact: true })).toBeVisible();
    const empty = viewer.locator('.shot-rows');
    await viewer.screenshot({ path: info.outputPath('viewer-empty.png') });
    await expect(empty).not.toContainText('choose Create shot from selection');
  } finally { await ctx.close(); }
});

test('viewer read-only inspector displays lens focal length', async ({ page, browser }) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Lens shot');
  await inspector(page).getByLabel('Lens (mm)', { exact: true }).fill('50');
  await inspector(page).getByLabel('Lens (mm)', { exact: true }).press('Enter');
  const email = 'qa-s2c-' + crypto.randomUUID() + '@example.com';
  const { ctx, page: viewer } = await newUserContext(browser, 'Viewer', email);
  try {
    expect((await page.request.post('/api/projects/' + projectId + '/members', { data: { email, role: 'viewer' } })).ok()).toBe(true);
    await viewer.goto('/p/' + projectId + '/d/' + docId);
    await button(viewer, 'Shot list').click();
    await button(viewer, '1-1 Lens shot').click();
    await expect(inspector(viewer)).toContainText('50');
  } finally { await ctx.close(); }
});

test('summary pluralizes a single shot', async ({ page }) => {
  await shotProject(page);
  await createShot(page, 'Only one');
  await expect(summary(page)).toContainText('1 shot ·');
});
