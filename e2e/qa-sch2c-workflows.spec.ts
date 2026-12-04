import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { shotProject } from './fixtures/shots';
import { newUserContext } from './helpers';

test.use({ serviceWorkers: 'block', actionTimeout: 8000 });
const board = (page: Page) => page.locator('.schedule-view:visible').last();
const button = (root: Page | Locator, name: string | RegExp) => root.getByRole('button', { name, exact: typeof name === 'string' });
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
const day = (root: Locator, name: string) => root.locator('.schedule-day').filter({ has: root.page().getByRole('heading', { name, exact: true }) });
const strip = (root: Locator, text: string) => root.locator('.schedule-list > li').filter({ hasText: text });

async function activate(page: Page, control: Locator) {
  await expect(control).toBeVisible();
  for (let step = 0; step < 160; step++) {
    if (await control.evaluate(el => el === document.activeElement)) {
      await page.keyboard.press('Enter');
      return;
    }
    await page.keyboard.press('Tab');
  }
  throw new Error('Control did not receive keyboard focus');
}

async function command(page: Page, name: string) {
  await expect(button(page, 'Command palette (Ctrl/Cmd+P)')).toBeVisible();
  await page.keyboard.press('Control+p');
  const palette = dialog(page, 'Command palette');
  await expect(palette.getByRole('combobox')).toBeFocused();
  await page.keyboard.type(name);
  await expect(palette.getByRole('option').filter({ hasText: name })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(palette).toHaveCount(0);
}

async function setup(page: Page, mixed = false) {
  const fixture = await shotProject(page, 'INT. TEST ROOM - DAY\n\nA private action.\n\nMIA\nReady.\n\nEXT. STREET - NIGHT\n\nA car leaves.');
  if (mixed) {
    const response = await page.request.post(`/api/projects/${fixture.projectId}/import`, { multipart: {
      file: { name: 'Unit B.fountain', mimeType: 'text/plain', buffer: Buffer.from('INT. PEER OFFICE - DAY\n\nTwo desks.') },
    } });
    await expect(response).toBeOK();
    await page.reload();
  }
  await command(page, 'Open Shooting Schedule');
  await expect(board(page).getByText('Choose or create a schedule.')).toBeVisible();
  await button(board(page), 'New schedule').click();
  const form = dialog(page, 'New schedule');
  await form.getByLabel('Schedule name').fill('Pickup shoot');
  await form.locator(`input[name=script][value="${fixture.docId}"]`).check();
  if (mixed) await form.getByLabel('Unit B').check();
  await button(form, 'Create schedule').click();
  await expect(board(page).getByText('No shoot days yet.')).toBeVisible();
  const id = await board(page).getByLabel('Schedule', { exact: true }).inputValue();
  return { ...fixture, id, exports: `/api/projects/${fixture.projectId}/schedule/${id}/` };
}

async function addDay(page: Page, name: string, unit: string) {
  await button(board(page), 'Add shoot day').click();
  const form = dialog(page, 'Add shoot day');
  await form.getByLabel('Day label').fill(name);
  await form.getByLabel('Shoot date').fill('2026-11-01');
  await form.getByLabel('Unit').fill(unit);
  await form.getByLabel('IANA timezone').fill('America/Toronto');
  await button(form, 'Save').click();
  await expect(day(board(page), name)).toBeVisible();
}

async function audit(page: Page, selector: string, label: string) {
  const results = await new AxeBuilder({ page }).include(selector).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  expect.soft(results.violations.map(({ id, nodes }) => ({ id, targets: nodes.map(node => node.target) })), label).toEqual([]);
}

test('SC6 SC8 SC9 SC11: AD drag and producer order, day recovery, exports and viewer', async ({ page, browser }, info) => {
  const fixture = await setup(page);
  const view = board(page);
  await addDay(page, 'Stage', 'Main');
  await addDay(page, 'Street', 'Second');
  const stage = day(view, 'Stage');
  const street = day(view, 'Street');
  const tray = view.locator('.schedule-tray');
  await tray.getByText('Filter scenes').click();
  await tray.getByLabel('Cast').fill('MIA');
  await expect(strip(tray, 'STREET - NIGHT')).toHaveCount(0);
  await strip(tray, 'TEST ROOM').dragTo(stage.locator('header'));
  await tray.getByLabel('Cast').clear();
  await strip(tray, 'STREET - NIGHT').dragTo(stage.locator('header'));
  await expect(tray.getByText('All active scenes are scheduled.')).toBeVisible();
  await strip(stage, 'STREET - NIGHT').dragTo(street.locator('header'));
  await expect(strip(street, 'STREET - NIGHT')).toBeVisible();
  await activate(page, button(street, 'Day earlier'));
  await expect(view.locator('.schedule-day h3')).toHaveText(['Street', 'Stage']);
  await expect(button(street, 'Street')).toBeFocused();
  await button(stage, 'Stage').click();
  await view.getByLabel('Day notes').fill('Private transport note');
  await button(view, 'Remove day').click();
  await expect(view.getByRole('heading', { name: 'Recovery', exact: true })).toBeVisible();
  await expect(view.locator('.schedule-board')).toContainText('TEST ROOM');
  await page.screenshot({ path: info.outputPath('recovery.png') });
  await button(view, 'Undo schedule edit').click();
  await expect(strip(stage, 'TEST ROOM')).toBeVisible();
  await expect(view.getByLabel('Day notes')).toHaveValue('Private transport note');
  await view.getByText('Day summary', { exact: true }).click();
  await expect(view.getByRole('rowheader')).toHaveText(['Street', 'Stage']);
  await page.screenshot({ path: info.outputPath('producer.png') });
  await expect.soft(view.getByText('Day removed. Its strips are in Recovery.', { exact: true }),
    'undo clears the obsolete removal announcement').toHaveCount(0, { timeout: 1500 });
  await activate(page, button(view, 'Preview exports'));
  const preview = dialog(page, 'Schedule exports');
  for (const name of ['Download CSV', 'Download day summary CSV', 'Download PDF']) {
    const pending = page.waitForEvent('download');
    await preview.getByRole('link', { name, exact: true }).click();
    const file = await (await pending).path();
    const contents = name.endsWith('PDF') ? execFileSync('pdftotext', [file, '-'], { encoding: 'utf8' }) : await readFile(file, 'utf8');
    expect(contents.indexOf('Second')).toBeGreaterThanOrEqual(0);
    expect(contents.indexOf('Main')).toBeGreaterThan(contents.indexOf('Second'));
    expect(contents).not.toContain('Private transport note');
  }
  await page.keyboard.press('Escape');
  await expect(button(view, 'Preview exports')).toBeFocused();
  for (const path of ['csv?notes=maybe', 'pdf?inactive=true&inactive=false', 'summary.csv?notes=']) {
    expect((await page.request.get(fixture.exports + path)).status(), path).toBe(400);
  }

  for (const module of ['shot-list', 'storyboard']) {
    for (const flag of ['recovery=yes', 'recovery=true&recovery=false']) {
      expect((await page.request.get(`/api/docs/${fixture.docId}/${module}/pdf?${flag}`)).status(), module + ' ' + flag).toBe(400);
    }
  }

  const email = `qa-sch2c-viewer-${crypto.randomUUID()}@example.com`;
  const { ctx, page: viewer } = await newUserContext(browser, 'Schedule viewer', email);
  try {
    await expect(await page.request.post(`/api/projects/${fixture.projectId}/members`, { data: { email, role: 'viewer' } })).toBeOK();
    await viewer.setViewportSize({ width: 390, height: 844 });
    await viewer.goto(`/p/${fixture.projectId}/d/${fixture.docId}`);
    await command(viewer, 'Open Shooting Schedule');
    await expect(board(viewer).locator('.schedule-day h3')).toHaveText(['Street', 'Stage']);
    await activate(viewer, button(board(viewer), 'Stage'));
    const notes = board(viewer).getByRole('textbox', { name: 'Day notes' });
    await expect(notes).toHaveValue('Private transport note');
    await expect(notes).not.toBeEditable();
    for (const name of ['Add shoot day', 'Remove day', 'Manage share links', 'Move to day…']) await expect(button(board(viewer), name)).toHaveCount(0);
    await expect(button(board(viewer), 'Preview exports')).toBeVisible();
    await audit(viewer, '.schedule-view', 'viewer at 390 px');
    await viewer.screenshot({ path: info.outputPath('viewer.png') });
  } finally { await ctx.close(); }
});

for (const split of [false, true]) {
  test(`SC12 keyboard section focus and Back at ${split ? 'split-pane width' : '390 px'}`, async ({ page }, info) => {
    await setup(page);
    await addDay(page, 'Stage', 'Main');
    let view = board(page);
    await strip(view.locator('.schedule-tray'), 'TEST ROOM').dragTo(day(view, 'Stage').locator('header'));
    if (split) {
      await page.setViewportSize({ width: 1150, height: 900 });
      await button(page, 'Split right').click();
      await expect(page.locator('.schedule-view:visible')).toHaveCount(2);
      view = page.locator('.leaf .schedule-view:visible').last();
    } else await page.setViewportSize({ width: 390, height: 844 });
    const tray = view.locator('.schedule-tray'), stripboard = view.locator('.schedule-board'), details = view.locator('.schedule-details');
    await activate(page, button(view, 'Unscheduled'));
    await expect(tray).toBeFocused();
    await activate(page, button(view, 'Stripboard'));
    await expect(stripboard).toBeFocused();
    await activate(page, button(strip(day(view, 'Stage'), 'TEST ROOM'), 'Return to unscheduled'));
    const scene = strip(tray, 'TEST ROOM').locator('.schedule-select');
    await expect(scene).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(details.getByRole('heading', { name: 'Details', exact: true })).toBeFocused();
    await activate(page, button(details, 'Back'));
    await expect(scene).toBeFocused();

    // Reopen the selected strip through the section button, which lives outside the tray.
    const detailsTab = button(view, 'Details');
    await activate(page, detailsTab);
    await expect(details.getByRole('heading', { name: 'Details', exact: true })).toBeFocused();
    for (const theme of ['dark', 'light']) {
      if (await page.locator('html').getAttribute('data-theme') !== theme) await command(page, 'Toggle light/dark theme');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await page.screenshot({ path: info.outputPath(`details-${theme}.png`) });
      await audit(page, '.schedule-view', theme + ' Details');
    }
    await activate(page, button(details, 'Back'));
    await expect(tray).toBeVisible();
    await page.screenshot({ path: info.outputPath('after-back.png') });
    await expect(detailsTab, 'Back restores the control that opened Details').toBeFocused({ timeout: 1500 });
  });
}

test('SC12 touch controls recover from a DST gap and schedule at 390 px', async ({ browser }, info) => {
  const context = await browser.newContext({ hasTouch: true, serviceWorkers: 'block' });
  try {
    const page = await context.newPage();
    await setup(page);
    await page.setViewportSize({ width: 390, height: 844 });
    const view = board(page);
    await button(view, 'Unscheduled').tap();
    const schedule = button(strip(view, 'TEST ROOM'), /Schedule scene/);
    await expect(schedule).toBeDisabled();
    await page.screenshot({ path: info.outputPath('empty.png') });
    await button(view, 'Add shoot day').tap();
    const form = dialog(page, 'Add shoot day');
    await form.getByLabel('Day label').fill('Stage');
    await form.getByLabel('Shoot date').fill('2026-03-08');
    await form.getByLabel('IANA timezone').fill('America/Toronto');
    await form.getByLabel('General call').fill('02:30');
    await button(form, 'Save').tap();
    await expect(form.getByRole('alert')).toContainText(/exist|gap/i);
    await page.screenshot({ path: info.outputPath('dst-error.png') });
    for (const theme of ['dark', 'light']) {
      if (await page.locator('html').getAttribute('data-theme') !== theme) await command(page, 'Toggle light/dark theme');
      await audit(page, '[role="dialog"]', theme + ' day error');
    }
    await form.getByLabel('General call').fill('03:30');
    await button(form, 'Save').tap();
    await expect(form).toHaveCount(0);
    await expect(schedule).toBeEnabled();
    expect((await schedule.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await schedule.tap();
    const move = dialog(page, 'Schedule scene');
    await move.getByLabel('Destination').selectOption({ label: 'Stage · 2026-03-08' });
    await button(move, 'Save').tap();
    await expect(strip(day(view, 'Stage'), 'TEST ROOM')).toBeVisible();
    await page.screenshot({ path: info.outputPath('touch-recovered.png') });
  } finally { await context.close(); }
});

async function holdSocket(page: Page, projectId: string, hold: boolean) {
  await page.evaluate(({ projectId, hold }) => {
    type Socket = { disconnect(): void; connect(): Promise<void>; held?: () => Promise<void> };
    const runtime = globalThis as unknown as { __inkConns: Map<string, { provider: { configuration: { websocketProvider: Socket } } }> };
    const socket = runtime.__inkConns.get('project:' + projectId)!.provider.configuration.websocketProvider;
    if (hold) {
      socket.held = socket.connect;
      socket.connect = async () => {};
      socket.disconnect();
    } else {
      socket.connect = socket.held ?? socket.connect;
      delete socket.held;
      void socket.connect();
    }
  }, { projectId, hold });
}

test('SC13 merged DST fold remains visible and a producer can repair and share it', async ({ page, browser }, info) => {
  const { projectId, docId, exports } = await setup(page);
  await addDay(page, 'Stage', 'Main');
  const editDay = async (client: Page) => {
    await button(day(board(client), 'Stage'), 'Edit day').click();
    return dialog(client, 'Edit shoot day');
  };
  const initial = await editDay(page);
  await initial.getByLabel('Shoot date').fill('2026-10-30');
  await button(initial, 'Save').click();
  const email = `qa-sch2c-editor-${crypto.randomUUID()}@example.com`;
  const { ctx, page: peer } = await newUserContext(browser, 'Second AD', email);
  try {
    await expect(await page.request.post(`/api/projects/${projectId}/members`, { data: { email, role: 'editor' } })).toBeOK();
    await peer.goto(`/p/${projectId}/d/${docId}`);
    await command(peer, 'Open Shooting Schedule');
    await expect(day(board(peer), 'Stage')).toContainText('2026-10-30');
    await holdSocket(peer, projectId, true);
    const offline = await editDay(peer);
    await offline.getByLabel('General call').fill('01:30');
    await offline.getByLabel('Call day offset').fill('1');
    await offline.getByLabel('Unit').fill('Pickup');
    await button(offline, 'Save').click();
    const online = await editDay(page);
    await online.getByLabel('Shoot date').fill('2026-10-31');
    await button(online, 'Save').click();
    const preview = async () => (await (await page.request.get(exports + 'preview')).json()).days[0];
    await expect.poll(async () => (await preview()).date).toBe('2026-10-31');
    await holdSocket(peer, projectId, false);
    for (const client of [page, peer]) {
      await expect(day(board(client), 'Stage')).toContainText('Pickup');
      await expect(day(board(client), 'Stage').getByRole('status')).toHaveText(/earlier or later occurrence/);
    }
    expect((await preview()).generalCall).toBeUndefined();
    await page.screenshot({ path: info.outputPath('dst-fold.png') });
    const repair = await editDay(page);
    await expect(repair.getByLabel('General call')).toHaveValue('01:30');
    await repair.getByLabel('Repeated local time').selectOption('later');
    await button(repair, 'Save').click();
    await expect(day(board(peer), 'Stage').getByRole('status')).toHaveCount(0);
    await expect.poll(preview).toMatchObject({ unit: 'Pickup', generalCall: { minute: 90, dayOffset: 1, fold: 'later' } });

    await button(board(page), 'Manage share links').click();
    await button(page, 'Create view-only link').click();
    const link = page.getByRole('link', { name: 'Open link', exact: true });
    await expect(link).toBeVisible();
    const guest = await browser.newContext();
    try {
      const shared = await guest.newPage();
      const url = new URL((await link.getAttribute('href'))!, page.url()).href;
      await shared.goto(url);
      await expect(shared.locator('.schedule-shared')).toContainText('General call · 01:30 · day +1 · later occurrence');
      await shared.screenshot({ path: info.outputPath('public-day-offset.png') });
    } finally { await guest.close(); }
  } finally { await ctx.close(); }
});

test('SC14 restoring one script keeps the mixed board, day and both strip IDs', async ({ page }, info) => {
  const { docId, exports, id } = await setup(page, true);
  await addDay(page, 'Stage', 'Main');
  const view = board(page);
  const stage = day(view, 'Stage');
  const tray = view.locator('.schedule-tray');
  const preview = async () => (await (await page.request.get(exports + 'preview')).json()).days[0] as {
    id: string; strips: { id: string; name: string }[];
  };
  await strip(tray, 'TEST ROOM').dragTo(stage.locator('header'));
  await expect.poll(async () => (await preview()).strips.length).toBe(1);
  const initial = await preview();
  const backup = await page.request.get(`/api/docs/${docId}/export/json`);
  await expect(backup).toBeOK();
  await strip(tray, 'PEER OFFICE').dragTo(stage.locator('header'));
  await expect.poll(async () => (await preview()).strips.length).toBe(2);
  const mixed = await preview();
  await strip(stage, 'PEER OFFICE').locator('.schedule-select').click();
  await view.getByLabel('Strip notes', { exact: true }).fill('Unit B remains here');
  await expect.poll(async () => (await (await page.request.get(exports + 'csv?notes=true')).text())).toContain('Unit B remains here');
  await button(strip(stage, 'TEST ROOM'), 'Return to unscheduled').click();
  await expect.poll(async () => (await preview()).strips.length).toBe(1);
  const file = { name: 'schedule.json', mimeType: 'application/json', buffer: await backup.body() };
  await expect(await page.request.post(`/api/docs/${docId}/import?mode=restore`, { multipart: { file } })).toBeOK();
  await expect.poll(preview).toMatchObject({ id: initial.id, strips: mixed.strips });
  await expect(view.getByLabel('Schedule', { exact: true }).locator('option')).toHaveCount(1);
  await expect(view.getByLabel('Schedule', { exact: true })).toHaveValue(id);
  await expect(view.getByLabel('Strip notes', { exact: true })).toHaveValue('Unit B remains here');
  await page.screenshot({ path: info.outputPath('mixed-restored.png') });
});

test('SC12 tray filters apply to strips returned to Unscheduled', async ({ page }, info) => {
  await setup(page);
  await addDay(page, 'Stage', 'Main');
  const view = board(page);
  const tray = view.locator('.schedule-tray');
  const stage = day(view, 'Stage');
  await strip(tray, 'TEST ROOM').dragTo(stage.locator('header'));
  await button(strip(stage, 'TEST ROOM'), 'Return to unscheduled').click();
  await expect(strip(tray, 'TEST ROOM')).toBeVisible();
  await tray.getByText('Filter scenes', { exact: true }).click();
  await tray.getByLabel('INT/EXT').fill('EXT');
  await expect(strip(tray, 'STREET - NIGHT')).toBeVisible();
  await page.screenshot({ path: info.outputPath('tray-ext-filter.png') });
  await expect(strip(tray, 'TEST ROOM')).toHaveCount(0, { timeout: 1500 });
});

test('SC12 the desktop Details actions fit inside a schedule pane with both sidebars open', async ({ page }, info) => {
  await setup(page);
  await addDay(page, 'Stage', 'Main');
  const view = board(page);
  const stage = day(view, 'Stage');
  await strip(view.locator('.schedule-tray'), 'TEST ROOM').dragTo(stage.locator('header'));
  await strip(stage, 'TEST ROOM').locator('.schedule-select').click();
  const details = view.locator('.schedule-details');
  const segment = button(details, 'Additional shooting segment');
  await expect(segment).toBeVisible();
  const outside = await segment.evaluate(node => {
    const buttonRight = node.getBoundingClientRect().right;
    const detailsRight = node.closest('.schedule-details')!.getBoundingClientRect().right;
    return Math.round(buttonRight - detailsRight);
  });
  await page.screenshot({ path: info.outputPath('desktop-details-clipped.png') });
  expect(outside, 'segment button right edge relative to Details').toBeLessThanOrEqual(0);
});
