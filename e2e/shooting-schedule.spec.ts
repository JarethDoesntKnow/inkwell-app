import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import * as Y from 'yjs';
import WebSocket from 'ws';
import { HocuspocusProvider } from '@hocuspocus/provider';
import { field, readScheduleRegisters, editSchedule, schedulePages } from '@inkwell/shared/modules/shooting-schedule';
import { newUserContext } from './helpers';
import { shotProject } from './fixtures/shots';

test.use({ serviceWorkers: 'block', actionTimeout: 10_000 });
const view = (page: Page) => page.locator('.schedule-view:visible').last();
const button = (page: Page, name: string) => view(page).getByRole('button', { name, exact: true });
const day = (page: Page, title: string) => view(page).locator('.schedule-day').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
const row = (page: Page, text: string) => view(page).locator('.schedule-list > li').filter({ hasText: text });
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });

async function command(page: Page, name: string) {
  await expect(page.getByRole('button', { name: 'Command palette (Ctrl/Cmd+P)', exact: true })).toBeVisible();
  await page.keyboard.press('Control+p');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette.getByRole('combobox').fill(name);
  const item = palette.getByRole('option').filter({ hasText: name }).first();
  await expect(item).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(palette).toHaveCount(0);
}

async function openSchedule(page: Page) {
  await command(page, 'Open Shooting Schedule');
  await expect(view(page).getByRole('heading', { name: 'Shooting Schedule', exact: true })).toBeVisible();
}
async function revealTray(page: Page) {
  const toggle = button(page, 'Unscheduled');
  if (await toggle.isVisible()) await toggle.click();
}
async function addDay(page: Page, title: string, unit: string) {
  await button(page, 'Add shoot day').click();
  const form = dialog(page, 'Add shoot day');
  await form.getByLabel('Day label').fill(title);
  await form.getByLabel('Shoot date').fill('2026-11-25');
  await form.getByLabel('Unit').fill(unit);
  await form.getByLabel('IANA timezone').fill('America/Toronto');
  await form.getByRole('button', { name: 'Save', exact: true }).press('Enter');
  await expect(day(page, title)).toBeVisible();
}
async function scheduleScene(page: Page, source: string, target: string) {
  await revealTray(page);
  await row(page, source).getByRole('button', { name: /Schedule scene/ }).press('Enter');
  const form = dialog(page, 'Schedule scene');
  await form.getByLabel('Destination').selectOption({ label: target });
  await form.getByRole('button', { name: 'Save', exact: true }).press('Enter');
  await expect(view(page).locator('.schedule-day').filter({ hasText: source })).toHaveCount(1);
}
async function setup(page: Page, screenplay?: string) {
  const scope = await shotProject(page, screenplay);
  await openSchedule(page);
  await button(page, 'New schedule').click();
  const form = dialog(page, 'New schedule');
  await form.getByLabel('Schedule name').fill('November shoot');
  await form.getByRole('checkbox', { name: 'Coverage', exact: true }).last().check();
  await form.getByRole('button', { name: 'Create schedule' }).click();
  await addDay(page, 'Stage', 'Main');
  await addDay(page, 'Street', 'Second');
  await scheduleScene(page, 'TEST ROOM', 'Stage · Main');
  await scheduleScene(page, 'STREET - NIGHT', 'Stage · Main');
  const id = await view(page).getByLabel('Schedule', { exact: true }).inputValue();
  return { ...scope, id, output: `/api/projects/${scope.projectId}/schedule/${id}/` };
}

async function move(page: Page, source: string, target: string) {
  await row(page, source).getByRole('button', { name: 'Move to day…', exact: true }).press('Enter');
  const form = dialog(page, 'Move strips');
  await form.getByLabel('Destination').selectOption({ label: target });
  await form.getByRole('button', { name: 'Move', exact: true }).press('Enter');
  await expect(form).toHaveCount(0);
}
async function offline(page: Page, projectId: string, disconnect: boolean) {
  await page.evaluate(({ projectId, disconnect }) => {
    type Socket = { disconnect(): void; connect(): Promise<void>; held?: () => Promise<void> };
    const runtime = globalThis as unknown as { __inkConns: Map<string, { provider: { configuration: { websocketProvider: Socket } } }> };
    const socket = runtime.__inkConns.get('project:' + projectId)!.provider.configuration.websocketProvider;
    if (disconnect) {
      socket.held = socket.connect;
      socket.connect = async () => {};
      socket.disconnect();
    } else {
      socket.connect = socket.held ?? socket.connect;
      delete socket.held;
      void socket.connect();
    }
  }, { projectId, disconnect });
}

test('SC6 SC7 SC9 SC11: keyboard order, return, meal, segments, extracted PDF/CSV, live share and revocation', async ({ page, browser }, info) => {
  const { output, id } = await setup(page,
    'INT. TEST ROOM - DAY\n\nThe camera follows a private action.\n\nMIA\nQuiet on set.\n\nEXT. STREET - NIGHT\n\nA car leaves.');
  const stage = day(page, 'Stage');
  // builder: WCAG 2.5.3 label-in-name (Finding #12) changed Move button accessible name to keep visible text contiguous ("Move before previous strip: <strip>").
  await stage.getByRole('button', { name: /Move before previous strip: .*STREET - NIGHT/ }).press('Enter');
  await expect(stage.locator('ol > li').first()).toContainText('STREET - NIGHT');
  await stage.locator('ol > li').first().getByRole('button', { name: 'Return to unscheduled' }).press('Enter');
  await expect(view(page).getByRole('region', { name: 'Unscheduled scenes' })).toContainText('STREET - NIGHT');
  await move(page, 'STREET - NIGHT', 'Street · Second');
  await stage.getByRole('button', { name: 'Add banner' }).click();
  await dialog(page, 'Add banner').getByLabel('Banner label').fill('Meal break');
  await dialog(page, 'Add banner').getByRole('button', { name: 'Save', exact: true }).press('Enter');
  await stage.locator('.schedule-select').filter({ hasText: 'TEST ROOM' }).click();
  await view(page).getByLabel('Strip notes', { exact: true }).fill('PRIVATE SCHEDULE NOTE');
  await button(page, 'Additional shooting segment').click();
  const segment = dialog(page, 'Additional shooting segment');
  await segment.getByLabel('Segment label').fill('Inserts');
  await segment.getByLabel('Allocated page eighths').fill('2');
  await segment.getByLabel('Destination').selectOption({ label: 'Street · Second' });
  await segment.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(row(page, 'Inserts')).toContainText('Allocations exceed scene pages');
  await expect.poll(async () => (await page.request.get(output + 'csv')).text()).toContain('Inserts');
  const csv = await (await page.request.get(output + 'csv')).text();
  expect(csv).toContain('Meal break');
  expect(csv).not.toContain('PRIVATE SCHEDULE NOTE');
  const standard = await (await page.request.get(output + 'summary.csv')).text();
  expect(standard).toContain('America/Toronto');
  await button(page, 'Preview exports').click();
  const download = page.waitForEvent('download');
  await dialog(page, 'Schedule exports').getByRole('link', { name: 'Download PDF' }).click();
  const path = info.outputPath('schedule.pdf');
  await (await download).saveAs(path);
  const pdf = execFileSync('pdftotext', [path, '-'], { encoding: 'utf8' });
  expect(pdf).toContain('America/Toronto');
  expect(pdf).toContain('Meal break');
  expect(pdf).toContain('Inserts');
  expect(pdf).not.toContain('PRIVATE SCHEDULE NOTE');
  await page.keyboard.press('Escape');

  await stage.getByRole('button', { name: 'Edit day', exact: true }).click();
  const editDay = dialog(page, 'Edit shoot day');
  await editDay.getByLabel('Shoot date').fill('2026-11-01');
  await editDay.getByLabel('General call').fill('01:30');
  await editDay.getByLabel('Repeated local time').selectOption('later');
  await editDay.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(async () => (await (await page.request.get(output + 'preview')).json()).days[0].generalCall?.fold).toBe('later');

  await button(page, 'Manage share links').click();
  const promised = ['schedule name', 'shoot day dates', 'units', 'timezones', 'general calls', 'active strips',
    'scene headings and numbers', 'script titles', 'page estimates', 'review status', 'cast character names'];
  const disclosure = page.getByText(/^The live link shows/);
  for (const field of promised) await expect(disclosure).toContainText(field);
  await page.getByRole('button', { name: 'Create view-only link' }).click();
  const shareUrl = await page.getByRole('link', { name: 'Open link', exact: true }).getAttribute('href');
  expect(shareUrl).toBeTruthy();
  const guest = await browser.newContext();
  try {
    const publicPage = await guest.newPage();
    await publicPage.goto(shareUrl!);
    await expect(publicPage.getByText('Live read-only schedule. Reload to see changes.')).toBeVisible();
    const shared = publicPage.locator('.schedule-shared');
    await expect(shared.getByRole('heading', { name: 'November shoot' })).toBeVisible();
    await expect(shared).toContainText('2026-11-01 · Main · America/Toronto');
    await expect(shared).toContainText('General call · 01:30 · later occurrence');
    await expect(shared.getByText(/Coverage.*MIA/).first()).toBeVisible();
    const preview = await (await page.request.get(output + 'preview')).json();
    for (const day of preview.days) {
      const rows = shared.locator('section').filter({ has: publicPage.getByRole('heading', { name: day.label, exact: true }) }).locator('li');
      await expect(rows).toHaveCount(day.strips.length);
      for (const [index, strip] of day.strips.entries()) {
        const row = rows.nth(index);
        await expect(row).toContainText(strip.name);
        if (strip.kind === 'scene') {
          await expect(row).toContainText(strip.script);
          await expect(row).toContainText(schedulePages(strip.eighths));
          await expect(row).toContainText(strip.changes.length ? strip.changes.join(', ') : 'Reviewed');
          for (const cast of strip.cast) await expect(row).toContainText(cast);
        }
      }
    }
    await expect(publicPage.getByText('Meal break')).toBeVisible();
    await expect(publicPage.locator('body')).not.toContainText('PRIVATE SCHEDULE NOTE');
    await expect(publicPage.locator('body')).not.toContainText('private action');
    const wrong = await (await page.request.post('/api/projects', { data: { name: 'Unrelated shoot' } })).json();
    expect((await page.request.post(`/api/projects/${wrong.project.id}/share-links`, { data: { kind: 'schedule', resourceId: id } })).status()).toBe(404);
    await page.getByRole('button', { name: 'Turn off link' }).click();
    await expect(page.getByRole('link', { name: 'Open link' })).toHaveCount(0);
    expect((await guest.request.get('/api/public' + shareUrl)).status()).toBe(404);
  } finally { await guest.close(); }
});

test('SC2 SC3 SC8: two authenticated contexts converge after competing offline moves and multi-strip undo preserves remote notes', async ({ page, browser }) => {
  const { projectId, docId } = await setup(page);
  const email = 'schedule-editor-' + crypto.randomUUID() + '@example.com';
  const { ctx, page: peer } = await newUserContext(browser, 'Second unit editor', email);
  try {
    await expect(await page.request.post('/api/projects/' + projectId + '/members', { data: { email, role: 'editor' } })).toBeOK();
    await peer.goto(`/p/${projectId}/d/${docId}`);
    await openSchedule(peer);
    await expect(day(peer, 'Stage')).toContainText('TEST ROOM');
    await offline(peer, projectId, true);
    await move(peer, 'TEST ROOM', 'Unscheduled tray');
    await move(page, 'TEST ROOM', 'Street · Second');
    await offline(peer, projectId, false);
    const placementHistoryCount = (client: Page) => client.evaluate(projectId => {
      const runtime = globalThis as unknown as { __inkConns: Map<string, { ydoc: Y.Doc }> };
      const map = runtime.__inkConns.get('project:' + projectId)?.ydoc.getMap('scStrips');
      const counts = new Map<string, number>();
      for (const key of map?.keys() ?? []) {
        const [id, field] = JSON.parse(key) as string[];
        if (field === 'placement') counts.set(id, (counts.get(id) ?? 0) + 1);
      }
      return Math.max(0, ...counts.values());
    }, projectId);
    for (const client of [page, peer]) {
      await expect.poll(() => placementHistoryCount(client)).toBe(3);
      await expect(row(client, 'TEST ROOM')).toHaveCount(1);
      const surface = await row(client, 'TEST ROOM').evaluate(node => node.closest('.schedule-tray') ? 'Unscheduled' : 'Stripboard');
      const toggle = button(client, surface);
      if (await toggle.isVisible()) await toggle.click();
      await row(client, 'TEST ROOM').getByRole('button', { name: /TEST ROOM/ }).first().click();
      await view(client).getByText('Placement history', { exact: true }).click();
      await expect(view(client).locator('details[open]')).toContainText('Earlier ·');
    }

    await peer.getByLabel('Strip notes', { exact: true }).fill('Peer keeps this note');
    await expect(page.getByLabel('Strip notes', { exact: true })).toHaveValue('Peer keeps this note');
    const roomSurface = await row(page, 'TEST ROOM').evaluate(node => node.closest('.schedule-tray') ? 'Unscheduled' : 'Stripboard');
    if (await button(page, roomSurface).isVisible()) await button(page, roomSurface).click();
    await row(page, 'TEST ROOM').getByRole('checkbox').check();
    if (await button(page, 'Stripboard').isVisible()) await button(page, 'Stripboard').click();
    await row(page, 'STREET - NIGHT').getByRole('checkbox').check();
    await button(page, 'Move selected (2)').click();
    await dialog(page, 'Move strips').getByLabel('Destination').selectOption({ label: 'Street · Second' });
    await dialog(page, 'Move strips').getByRole('button', { name: 'Move', exact: true }).click();
    await expect(day(page, 'Street')).toContainText('STREET - NIGHT');
    await button(page, 'Undo schedule edit').click();
    await expect(day(page, 'Stage')).toContainText('STREET - NIGHT');
    await expect(page.getByLabel('Strip notes', { exact: true })).toHaveValue('Peer keeps this note');
  } finally {
    await offline(peer, projectId, false).catch(() => {});
    await ctx.close();
  }
});

test('SC4 SC5 SC10: script review and omitted recovery survive JSON restore and project duplication', async ({ page }) => {
  const { projectId, docId, output } = await setup(page);
  await row(page, 'TEST ROOM').getByRole('button', { name: /TEST ROOM/ }).first().click();
  await page.getByLabel('Strip notes', { exact: true }).fill('Keep the review notes');
  const scriptTab = page.getByRole('tab', { name: 'Coverage', exact: true }).last();
  const scheduleTab = page.getByRole('tab', { name: 'November shoot', exact: true }).last();
  await scriptTab.click();
  const heading = page.locator('.pm-script:visible .el-scene').first();
  await heading.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' EXTRA');
  await scheduleTab.click();
  await expect(row(page, 'TEST ROOM')).toContainText('heading');
  await button(page, 'Review scene changes').click();
  await dialog(page, 'Review scene changes').getByRole('button', { name: 'Mark reviewed' }).click();
  await expect(row(page, 'TEST ROOM')).not.toContainText('· heading');
  await scriptTab.click();
  await heading.click();
  await command(page, 'Omit scene');
  await expect(heading).toHaveClass(/omitted/);
  await scheduleTab.click();
  await expect(row(page, 'TEST ROOM')).toContainText('inactive');
  await expect(page.getByLabel('Strip notes', { exact: true })).toHaveValue('Keep the review notes');
  await expect.poll(async () => (await page.request.get(output + 'csv')).text()).not.toContain('TEST ROOM');
  await button(page, 'Review scene changes').click();
  await dialog(page, 'Review scene changes').getByRole('button', { name: 'Mark reviewed' }).click();
  await scriptTab.click();
  await heading.click();
  await command(page, 'Restore omitted scene heading');
  await expect(heading).not.toHaveClass(/omitted/);
  await scheduleTab.click();
  await expect(row(page, 'TEST ROOM')).toContainText('restored');
  await scriptTab.click();
  await page.getByRole('button', { name: 'Index cards', exact: true }).click();
  await page.getByLabel(/^Scene 1:/).getByRole('button', { name: 'Delete scene' }).click();
  await page.getByRole('dialog', { name: 'Delete scene?' }).getByRole('button', { name: 'Delete', exact: true }).click();
  await scheduleTab.click();
  await expect(row(page, 'TEST ROOM')).toContainText('orphan');
  await expect(row(page, 'STREET - NIGHT')).toContainText('renumbered');
  const archive = await page.request.get(`/api/docs/${docId}/export/json`);
  await expect(archive).toBeOK();
  const file = { name: 'schedule.json', mimeType: 'application/json', buffer: await archive.body() };
  const restore = await page.request.post(`/api/docs/${docId}/import?mode=restore`, { multipart: { file } });
  expect(restore.ok(), await restore.text()).toBe(true);
  await expect(row(page, 'TEST ROOM')).toContainText('orphan');
  const duplicate = await page.request.post(`/api/projects/${projectId}/duplicate`, { data: { name: 'Duplicate shoot' } });
  expect(duplicate.ok(), await duplicate.text()).toBe(true);
  const { project } = await duplicate.json();
  await page.goto('/p/' + project.id);
  await openSchedule(page);
  await expect(row(page, 'TEST ROOM')).toContainText('orphan');
  await row(page, 'TEST ROOM').getByRole('button', { name: /TEST ROOM/ }).first().click();
  await expect(page.getByLabel('Strip notes', { exact: true })).toHaveValue('Keep the review notes');
});

test('SC9 SC12: viewer sync and share controls, pane-local navigation and 390px axe scans', async ({ page, browser }, info) => {
  const { projectId, docId, id, output } = await setup(page);
  const email = 'schedule-viewer-' + crypto.randomUUID() + '@example.com';
  const { ctx, page: viewer } = await newUserContext(browser, 'Schedule viewer', email);
  const doc = new Y.Doc();
  let provider: HocuspocusProvider | undefined;
  try {
    await expect(await page.request.post('/api/projects/' + projectId + '/members', { data: { email, role: 'viewer' } })).toBeOK();
    await viewer.goto(`/p/${projectId}/d/${docId}`);
    await openSchedule(viewer);
    await expect(day(viewer, 'Stage')).toContainText('TEST ROOM');
    await expect(button(viewer, 'New schedule')).toHaveCount(0);
    await expect(button(viewer, 'Manage share links')).toHaveCount(0);
    await expect(await viewer.request.get(output + 'csv')).toBeOK();
    expect((await viewer.request.post(`/api/projects/${projectId}/share-links`, { data: { kind: 'schedule', resourceId: id } })).status()).toBe(403);
    const session = (await ctx.cookies()).find(cookie => cookie.name.includes('session'))!.value;
    let outgoing = 0;
    provider = new HocuspocusProvider({
      url: `ws://localhost:${process.env.E2E_PORT}/collab`, name: 'project:' + projectId,
      document: doc, token: session + ':0', WebSocketPolyfill: WebSocket, onOutgoingMessage: () => { outgoing++; },
    });
    await expect.poll(() => provider?.isSynced).toBe(true);
    expect(field(readScheduleRegisters(doc).maps.get('scSchedules')!, id, 'name')).toBe('November shoot');
    const before = outgoing;
    editSchedule(doc, { writer: crypto.randomUUID(), clock: 0 }, [['scSchedules', id, 'name', 'Viewer mutation']]);
    await expect.poll(() => outgoing).toBeGreaterThan(before);
    await expect.poll(() => provider?.hasUnsyncedChanges).toBe(true);
    expect((await (await page.request.get(output + 'preview')).json()).name).toBe('November shoot');

    await page.getByRole('button', { name: 'Split right', exact: true }).click();
    await expect(page.locator('.schedule-view:visible')).toHaveCount(2);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(view(page).getByRole('button', { name: 'Unscheduled', exact: true })).toBeVisible();
    await button(page, 'Unscheduled').click();
    await expect(view(page).getByRole('heading', { name: 'Unscheduled', exact: true })).toBeVisible();
    const scan = async (size: string) => {
      for (const theme of ['dark', 'light']) {
        if (await page.locator('html').getAttribute('data-theme') !== theme) await command(page, 'Toggle light/dark theme');
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await page.screenshot({ path: info.outputPath(`schedule-${size}-${theme}.png`) });
        const results = await new AxeBuilder({ page }).include('.schedule-view').withTags(['wcag2a', 'wcag2aa']).analyze();
        expect(results.violations, size + ' ' + theme).toEqual([]);
      }
    };
    await scan('390');
    await page.setViewportSize({ width: 1400, height: 900 });
    await scan('split');
    await page.setViewportSize({ width: 780, height: 900 });
    await page.evaluate(() => { document.documentElement.style.zoom = '2'; });
    await expect(button(page, 'Unscheduled')).toBeVisible();
    await button(page, 'Unscheduled').click();
    await expect(view(page).getByRole('heading', { name: 'Unscheduled', exact: true })).toBeVisible();
  } finally { provider?.destroy(); doc.destroy(); await ctx.close(); }
});

test('SC15: a loading sidebar makes the screenplay inert for native editing and composition', async ({ page, context }) => {
  await shotProject(page);
  const editor = page.locator('.pm-script:visible');
  await expect(editor).toHaveAttribute('contenteditable', 'true');
  const original = await editor.innerHTML();
  const assets = resolve(process.env.WEB_DIST ?? 'apps/web/dist', 'assets');
  const chunks = readdirSync(assets).filter(file => /^Panel-.*\.js$/.test(file) && readFileSync(resolve(assets, file), 'utf8').includes('Schedule sidebar'));
  expect(chunks).toHaveLength(1);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/assets/' + chunks[0], async route => {
    await held;
    await route.continue();
  });
  try {
    await page.getByRole('tab', { name: 'Schedule', exact: true }).click();
    await expect(page.locator('[data-panel-loading]')).toBeVisible();
    await expect(editor).toHaveAttribute('contenteditable', 'false');
    await expect(editor).toHaveAttribute('inert');
    await editor.evaluate(node => node.focus());
    await expect(editor).not.toBeFocused();
    await page.keyboard.type('Blocked text');
    for (const key of ['Tab', 'Enter', 'Backspace', 'Control+b']) await page.keyboard.press(key);
    const cdp = await context.newCDPSession(page);
    try {
      await cdp.send('Input.imeSetComposition', { text: '入力中', selectionStart: 3, selectionEnd: 3 });
      await cdp.send('Input.insertText', { text: '確定' });
    } finally { await cdp.detach(); }
    await editor.evaluate(node => {
      const clipboard = new DataTransfer();
      clipboard.setData('text/plain', 'Blocked paste');
      node.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: clipboard }));
      const dataTransfer = new DataTransfer();
      dataTransfer.setData('text/plain', 'Blocked drop');
      node.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
    });
    expect(await editor.innerHTML()).toBe(original);
  } finally { release(); }
  await expect(editor).toHaveAttribute('contenteditable', 'true');
  await page.reload();
  await expect(editor).toContainText('private action');
  await expect(editor).not.toContainText(/Blocked|確定|入力中/);
});
