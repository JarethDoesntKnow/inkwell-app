import AxeBuilder from '@axe-core/playwright';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { newUserContext } from './helpers';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { shotProject } from './fixtures/shots';

test.use({ serviceWorkers: 'block', actionTimeout: 8000 });
const schedule = (page: Page) => page.locator('.schedule-view:visible').last();
const getButton = (root: Page | Locator, name: string | RegExp) => root.getByRole('button', { name, exact: typeof name === 'string' });
const day = (page: Page, board: Locator, label: string) => board.locator('.schedule-day').filter({ has: page.getByRole('heading', { name: label, exact: true }) });
const strip = (surface: Locator, heading: string) => surface.locator('.schedule-list > li').filter({ hasText: heading });
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });

async function pick(page: Page, name: string) {
  await expect(getButton(page, 'Command palette (Ctrl/Cmd+P)')).toBeVisible();
  await page.keyboard.press('Control+p');
  await expect(dialog(page, 'Command palette').getByRole('combobox')).toBeFocused();
  await page.keyboard.type(name);
  await expect(dialog(page, 'Command palette').getByRole('option').filter({ hasText: name })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(dialog(page, 'Command palette')).toHaveCount(0);
}

async function focusByTab(page: Page, target: Locator, key = 'Tab') {
  for (let i = 0; i < 160; i++) {
    if (await target.evaluate(node => node === document.activeElement)) return;
    await page.keyboard.press(key);
  }
  throw new Error('Control did not receive focus in the tab order');
}

async function enterByTab(page: Page, target: Locator) {
  await focusByTab(page, target);
  await page.keyboard.press('Enter');
}

async function create(page: Page) {
  const project = await shotProject(page);
  await pick(page, 'Open Shooting Schedule');
  const board = schedule(page);
  await expect(board.getByText('Choose or create a schedule.')).toBeVisible();
  await getButton(board, 'New schedule').click();
  const form = dialog(page, 'New schedule');
  await form.getByLabel('Schedule name').fill('Night exterior schedule');
  await form.locator('input[name=script][value="' + project.docId + '"]').check();
  await getButton(form, 'Create schedule').click();
  await expect(board.getByText('No shoot days yet.')).toBeVisible();
  return project;
}

async function addDay(page: Page, label: string, unit: string, date?: string) {
  await getButton(schedule(page), 'Add shoot day').click();
  const form = dialog(page, 'Add shoot day');
  await form.getByLabel('Day label').fill(label);
  if (date) await form.getByLabel('Shoot date').fill(date);
  await form.getByLabel('Unit').fill(unit);
  await form.getByLabel('IANA timezone').fill('America/Toronto');
  await getButton(form, 'Save').click();
  await expect(day(page, schedule(page), label)).toBeVisible();
}

async function destination(page: Page, title: string, label: string, submit: string) {
  const form = dialog(page, title);
  const select = form.getByLabel('Destination');
  await expect(select).toBeFocused();
  const index = await select.locator('option').evaluateAll((options, wanted) =>
    options.findIndex(option => option.textContent === wanted), label);
  expect(index, label + ' is a valid destination').toBeGreaterThanOrEqual(0);
  await page.keyboard.press('Home');
  for (let step = 0; step < index; step++) await page.keyboard.press('ArrowDown');
  await expect(select.locator('option:checked')).toHaveText(label);
  await enterByTab(page, getButton(form, submit));
  await expect(form).toHaveCount(0);
}

test('AD and producer split a day’s workload, preserve strip order and compare board, CSV, PDF and live share', async ({ page, browser }, info) => {
  const { projectId, docId } = await create(page);
  const board = schedule(page);
  await addDay(page, 'Stage', 'Main', '2026-11-25');
  const stage = day(page, board, 'Stage');
  const tray = board.locator('.schedule-tray');
  await tray.getByText('Filter scenes', { exact: true }).click();
  await tray.getByLabel('INT/EXT').fill('EXT');
  await expect(strip(tray, 'TEST ROOM')).toHaveCount(0);
  await tray.getByLabel('INT/EXT').fill('NO MATCH');
  await expect(tray.getByText('No scenes match these filters.')).toBeVisible();
  await tray.getByLabel('INT/EXT').clear();
  await strip(tray, 'TEST ROOM').dragTo(stage.locator('header'));
  await expect(strip(stage, 'TEST ROOM')).toBeVisible();
  await strip(tray, 'STREET - NIGHT').dragTo(stage.locator('header'));
  await expect(tray.getByText('All active scenes are scheduled.')).toBeVisible();
  await expect(stage.locator('header')).toContainText('2 scene strips');

  await addDay(page, 'Street', 'Second', '2026-11-25');
  const street = day(page, board, 'Street');
  await strip(stage, 'STREET - NIGHT').dragTo(street.locator('header'));
  await expect(strip(street, 'STREET - NIGHT')).toBeVisible();
  await expect(strip(stage, 'STREET - NIGHT')).toHaveCount(0);
  await getButton(street, 'Day earlier').press('Enter');
  await expect(board.locator('.schedule-day').first()).toContainText('Street');
  for (const section of [stage, street]) await expect(section.locator('header')).toContainText('2026-11-25');

  await getButton(stage, 'Add banner').click();
  await dialog(page, 'Add banner').getByLabel('Banner label').fill('Meal break');
  await getButton(dialog(page, 'Add banner'), 'Save').click();
  // builder: WCAG 2.5.3 label-in-name (Finding #12) changed Move button accessible name to keep visible text contiguous ("Move before previous strip: Meal break").
  await enterByTab(page, getButton(stage, /Move before previous strip: Meal break/));
  await expect(stage.locator('ol > li').first()).toContainText('Meal break');
  await expect(stage.locator('ol > li').first().locator('.schedule-select')).toBeFocused();
  await enterByTab(page, getButton(strip(street, 'STREET - NIGHT'), 'Return to unscheduled'));
  await expect(strip(tray, 'STREET - NIGHT').locator('.schedule-select')).toBeFocused();
  await enterByTab(page, getButton(strip(tray, 'STREET - NIGHT'), 'Move to day…'));
  await destination(page, 'Move strips', 'Street · Second', 'Move');
  await expect(strip(street, 'STREET - NIGHT').locator('.schedule-select')).toBeFocused();

  await getButton(stage, 'Edit day').click();
  const edit = dialog(page, 'Edit shoot day');
  await edit.getByLabel('General call').fill('06:45');
  await getButton(edit, 'Save').click();
  await getButton(stage, 'Edit day').click();
  await expect(edit.getByLabel('General call')).toHaveValue('06:45');
  await page.keyboard.press('Escape');

  await stage.getByRole('button', { name: 'Stage', exact: true }).click();
  await board.getByLabel('Day notes', { exact: true }).fill('Private parking instructions');
  await board.getByText('Day summary', { exact: true }).click();
  const summaries = await board.getByRole('table').getByRole('row').filter({ hasText: 'scene strips' }).allTextContents();
  expect(summaries.map(row => row.match(/^(Street|Stage)/)?.[0])).toEqual(['Street', 'Stage']);
  expect(summaries.every(row => row.includes('1 scene strips'))).toBe(true);
  await page.screenshot({ path: info.outputPath('producer-desktop.png') });

  await getButton(board, 'Preview exports').click();
  const preview = dialog(page, 'Schedule exports');
  const totals = await preview.locator('li').allTextContents();
  expect(totals.map(row => row.split(' · ')[0])).toEqual(['Street', 'Stage']);
  await expect.poll(async () => {
    const id = await board.getByLabel('Schedule', { exact: true }).inputValue();
    const response = await page.request.get('/api/projects/' + projectId + '/schedule/' + id + '/csv');
    return response.text();
  }).toContain('Meal break');
  for (const label of ['Download CSV', 'Download day summary CSV', 'Download PDF']) {
    const download = page.waitForEvent('download');
    await preview.getByRole('link', { name: label, exact: true }).click();
    const file = await (await download).path();
    const output = label.endsWith('PDF') ? execFileSync('pdftotext', [file, '-'], { encoding: 'utf8' }) :
      await readFile(file, 'utf8');
    expect(output.indexOf('Second')).toBeGreaterThanOrEqual(0);
    expect(output.indexOf('Main')).toBeGreaterThan(output.indexOf('Second'));
    expect(output).not.toContain('Private parking instructions');
  }
  await page.keyboard.press('Escape');
  await expect(getButton(board, 'Preview exports')).toBeFocused();

  await getButton(board, 'Manage share links').click();
  await expect(page.getByRole('dialog')).toContainText('Private notes and directory details stay in the project.');
  await getButton(page, 'Create view-only link').click();
  const link = page.getByRole('link', { name: 'Open link', exact: true });
  await expect(link).toBeVisible();
  const url = await link.getAttribute('href');
  const id = await board.getByLabel('Schedule', { exact: true }).inputValue();
  await expect.poll(async () => {
    const response = await page.request.get('/api/projects/' + projectId + '/schedule/' + id + '/preview');
    return (await response.json()).days.find((row: { label: string }) => row.label === 'Stage')?.generalCall?.minute;
  }).toBe(405);
  const email = 'qa-sch1c-viewer-' + crypto.randomUUID() + '@example.com';
  const { ctx, page: viewer } = await newUserContext(browser, 'Schedule viewer', email);
  try {
    await expect(await page.request.post('/api/projects/' + projectId + '/members', {
      data: { email, role: 'viewer' },
    })).toBeOK();
    await viewer.goto('/p/' + projectId + '/d/' + docId);
    await pick(viewer, 'Open Shooting Schedule');
    const viewerBoard = schedule(viewer);
    await expect(viewerBoard.locator('.schedule-day h3')).toHaveText(['Street', 'Stage']);
    for (const label of ['New schedule', 'Add shoot day', 'Manage share links', 'Move to day…']) {
      await expect(getButton(viewerBoard, label)).toHaveCount(0);
    }
    await getButton(viewerBoard, 'Stage').click();
    const notes = viewerBoard.getByRole('textbox', { name: 'Day notes' });
    await expect(notes).toHaveValue('Private parking instructions');
    await expect(notes).not.toBeEditable();
    await expect(getButton(viewerBoard, 'Preview exports')).toBeVisible();
    await viewer.screenshot({ path: info.outputPath('project-viewer.png') });
  } finally {
    await ctx.close();
  }
  const guest = await browser.newContext({ serviceWorkers: 'block' });
  try {
    const publicPage = await guest.newPage();
    await publicPage.goto(url!);
    await expect(publicPage.getByText('Live read-only schedule. Reload to see changes.')).toBeVisible();
    const sharedDays = publicPage.locator('.schedule-shared > section');
    await expect(sharedDays.getByRole('heading')).toHaveText(['Street', 'Stage']);
    for (const [index, total] of totals.entries()) {
      await expect(sharedDays.nth(index)).toContainText(total.split(' · ').slice(1).join(' · '));
    }
    await expect(publicPage.getByText('Meal break')).toBeVisible();
    await expect(publicPage.locator('body')).not.toContainText('Private parking instructions');
    await publicPage.screenshot({ path: info.outputPath('public-share.png') });
    await expect(sharedDays.nth(1), 'the share dialog promises general calls').toContainText(/0?6:45/);
  } finally {
    await guest.close();
  }
});

test('390 px keyboard moves recover focus in the destination and in the active split pane', async ({ page }, info) => {
  await create(page);
  await addDay(page, 'Stage', 'Main');
  await addDay(page, 'Street', 'Second');
  await page.setViewportSize({ width: 390, height: 844 });
  const board = schedule(page);
  await enterByTab(page, getButton(board, 'Unscheduled'));
  await enterByTab(page, getButton(strip(board, 'TEST ROOM'), /Schedule scene/));
  await destination(page, 'Schedule scene', 'Stage · Main', 'Save');
  let room = strip(day(page, board, 'Stage'), 'TEST ROOM');
  await expect(room.locator('.schedule-select')).toBeFocused();
  await enterByTab(page, getButton(room, 'Move to day…'));
  await destination(page, 'Move strips', 'Street · Second', 'Move');
  room = strip(day(page, board, 'Street'), 'TEST ROOM');
  await expect(room.locator('.schedule-select')).toBeFocused();

  await page.setViewportSize({ width: 1150, height: 900 });
  await getButton(page, 'Split right').click();
  await expect(page.locator('.schedule-view:visible')).toHaveCount(2);
  await expect(getButton(board, 'Unscheduled')).toBeVisible();
  room = strip(day(page, board, 'Street'), 'TEST ROOM');
  await enterByTab(page, getButton(room, 'Return to unscheduled'));
  await expect(strip(board.locator('.schedule-tray'), 'TEST ROOM').locator('.schedule-select')).toBeFocused();
  await expect(page.locator('.active-leaf .schedule-tray:visible')).toBeVisible();
  await page.screenshot({ path: info.outputPath('split-keyboard-focus.png') });
});

test('390 px Details and Back keep keyboard focus on an unscheduled strip', async ({ page }, info) => {
  await create(page);
  await addDay(page, 'Stage', 'Main');
  const board = schedule(page);
  await getButton(strip(board, 'TEST ROOM'), /Schedule scene/).click();
  await destination(page, 'Schedule scene', 'Stage · Main', 'Save');
  await page.setViewportSize({ width: 390, height: 844 });
  await enterByTab(page, getButton(strip(board, 'TEST ROOM'), 'Return to unscheduled'));
  const room = strip(board.locator('.schedule-tray'), 'TEST ROOM').locator('.schedule-select');
  await expect(room).toBeFocused();
  await page.keyboard.press('Enter');
  const details = board.locator('.schedule-details');
  await expect(details).toBeVisible();
  await page.screenshot({ path: info.outputPath('390-details.png') });
  expect.soft(await details.locator(':focus').count(), 'focus enters the Details drill-in').toBe(1);
  await enterByTab(page, getButton(details, 'Back'));
  await page.screenshot({ path: info.outputPath('390-after-back.png') });
  await expect.soft(room).toBeVisible();
  await expect(room).toBeFocused();
});

test('390 px editor board and day dialog axe scans in both themes', async ({ page }, info) => {
  await create(page);
  await addDay(page, 'Stage', 'Main');
  await getButton(strip(schedule(page), 'TEST ROOM'), /Schedule scene/).click();
  await destination(page, 'Schedule scene', 'Stage · Main', 'Save');
  await page.setViewportSize({ width: 390, height: 844 });
  for (const theme of ['dark', 'light']) {
    if (await page.locator('html').getAttribute('data-theme') !== theme) await pick(page, 'Toggle light/dark theme');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await page.screenshot({ path: info.outputPath('390-board-' + theme + '.png') });
    const boardScan = await new AxeBuilder({ page }).include('.schedule-view').withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
    expect.soft(boardScan.violations.map(({ id, nodes }) => ({ id, targets: nodes.map(node => node.target) })), theme + ' board').toEqual([]);
    await enterByTab(page, getButton(schedule(page), 'Add shoot day'));
    const form = dialog(page, 'Add shoot day');
    await expect(form.getByLabel('Day label')).toBeFocused();
    await page.screenshot({ path: info.outputPath('390-dialog-' + theme + '.png') });
    const dialogScan = await new AxeBuilder({ page }).include('[role="dialog"]').withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
    expect.soft(dialogScan.violations.map(({ id, nodes }) => ({ id, targets: nodes.map(node => node.target) })), theme + ' dialog').toEqual([]);
    await page.keyboard.press('Escape');
    await expect(getButton(schedule(page), 'Add shoot day')).toBeFocused();
  }
});

test('graph opens the schedule and shoot-day tabs by name and removes tombstoned days from navigation', async ({ page }, info) => {
  await create(page);
  await addDay(page, 'Stage', 'Main');
  await getButton(strip(schedule(page), 'TEST ROOM'), /Schedule scene/).click();
  await destination(page, 'Schedule scene', 'Stage · Main', 'Save');
  await pick(page, 'Open graph view');
  const graph = page.locator('.graph-panel');
  const stage = graph.locator('g[data-node-id^="shoot-day:"]');
  const scheduleNode = graph.locator('g[data-node-id^="schedule:"]');
  await expect(stage).toBeVisible();
  await expect(scheduleNode).toBeVisible();
  await page.screenshot({ path: info.outputPath('schedule-graph.png') });

  const graphTab = page.getByRole('tab', { name: 'Graph view', exact: true });
  for (const [node, title] of [[scheduleNode, 'Night exterior schedule'], [stage, 'Stage']] as const) {
    await graphTab.click();
    await node.focus();
    await page.keyboard.press('Space');
    await getButton(page.getByRole('complementary', { name: 'Node details' }), 'Open').click();
    await expect(page.getByRole('tab', { name: title, exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(day(page, schedule(page), 'Stage')).toContainText('TEST ROOM');
  }
  const board = schedule(page);
  await getButton(board, 'Stage').click();
  await getButton(board, 'Remove day').click();
  await expect(board.getByRole('heading', { name: 'Recovery', exact: true })).toBeVisible();
  await expect(strip(board, 'TEST ROOM')).toContainText('recovery');
  await graphTab.click();
  await expect(stage).toHaveCount(0);
  await page.getByRole('tab', { name: 'Stage', exact: true }).click();
  await getButton(board, 'Restore day').click();
  await expect(day(page, board, 'Stage')).toContainText('TEST ROOM');
  await graphTab.click();
  await expect(stage).toBeVisible();
});

test('empty schedule and invalid day input recover in a 390 px keyboard flow', async ({ page }, info) => {
  await create(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const board = schedule(page);
  await expect(board.getByText('No shoot days yet.')).toBeVisible();
  await enterByTab(page, getButton(board, 'Unscheduled'));
  await expect(getButton(strip(board, 'TEST ROOM'), /Schedule scene/)).toBeDisabled();
  await page.screenshot({ path: info.outputPath('390-empty.png') });
  await enterByTab(page, getButton(board, 'Add shoot day'));
  const form = dialog(page, 'Add shoot day');
  await expect(form.getByLabel('Day label')).toBeFocused();
  await page.keyboard.type('Undated pickup');
  const timezone = form.getByLabel('IANA timezone');
  await focusByTab(page, timezone);
  await page.keyboard.press('Control+a');
  await page.keyboard.type('Toronto');
  await enterByTab(page, getButton(form, 'Save'));
  await expect(form.getByRole('alert')).toHaveText('Enter a valid IANA timezone.');
  await page.screenshot({ path: info.outputPath('390-day-error.png') });
  await focusByTab(page, timezone, 'Shift+Tab');
  await page.keyboard.press('Control+a');
  await page.keyboard.type('America/Toronto');
  await enterByTab(page, getButton(form, 'Save'));
  await expect(form).toHaveCount(0);
  await enterByTab(page, getButton(board, 'Stripboard'));
  await expect(day(page, board, 'Undated pickup')).toContainText('Unscheduled date');
});

test.describe('390 px touch controls', () => {
  test.use({ hasTouch: true });

  test('tapping the tray and move controls schedules a scene', async ({ page }, info) => {
    await create(page);
    await addDay(page, 'Stage', 'Main');
    await page.setViewportSize({ width: 390, height: 844 });
    const board = schedule(page);
    const tray = getButton(board, 'Unscheduled');
    await expect(tray).toBeVisible();
    expect((await tray.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await tray.tap();
    const action = getButton(strip(board, 'TEST ROOM'), /Schedule scene/);
    await expect(action).toBeVisible();
    expect((await action.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await action.tap();
    const form = dialog(page, 'Schedule scene');
    await form.getByLabel('Destination').selectOption({ label: 'Stage · Main' });
    await getButton(form, 'Save').tap();
    await expect(strip(day(page, board, 'Stage'), 'TEST ROOM')).toBeVisible();
    await page.screenshot({ path: info.outputPath('390-tap.png') });
  });
});
