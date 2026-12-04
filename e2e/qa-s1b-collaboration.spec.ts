import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { createShot, shotProject } from './fixtures/shots';
import { newUserContext } from './helpers';

const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: true });
const notes = (page: Page) => page.getByRole('textbox', { name: 'Notes', exact: true });
const inspector = (page: Page) => page.locator('.shot-inspector:visible');
const summary = (page: Page) => page.locator('.shot-summary:visible');
const line = (page: Page, text: string) => page.locator('.pm-script:visible .el').filter({ hasText: text });


async function setOffline(ctx: BrowserContext, page: Page, projectId: string, offline: boolean) {
  if (offline) await ctx.setOffline(true);
  else await ctx.setOffline(false);
  // Chromium's network emulation leaves existing WebSockets open until they time out.
  await page.evaluate(({ projectId, offline }) => {
    type Socket = { disconnect(): void; connect(): Promise<void> };
    const connections = (globalThis as unknown as {
      __inkConns: Map<string, { provider: { configuration: { websocketProvider: Socket } } }>;
    }).__inkConns;
    const socket = connections.get('project:' + projectId)!.provider.configuration.websocketProvider;
    if (offline) socket.disconnect();
    else void socket.connect();
  }, { projectId, offline });
}

async function member(owner: Page, browser: Browser, projectId: string, docId: string) {
  const email = `qa-s1b-${randomUUID()}@example.com`;
  const peer = await newUserContext(browser, 'Shot editor', email);
  const response = await owner.request.post(`/api/projects/${projectId}/members`, { data: { email, role: 'editor' } });
  expect(response.ok(), await response.text()).toBe(true);
  await peer.page.goto(`/p/${projectId}/d/${docId}`);
  await expect(peer.page.getByText('Saved & synced')).toBeVisible();
  return peer;
}

async function openShot(page: Page, title: string) {
  await button(page, 'Shot list').click();
  await page.getByRole('button', { name: new RegExp('^\\d+-\\d+ ' + title + '$') }).click();
  await expect(summary(page)).toContainText('Saved');
}

async function setTitle(page: Page, title: string) {
  const input = inspector(page).getByLabel('Title');
  await input.fill(title);
  await input.press('Tab');
}

async function openRelink(page: Page, target: string) {
  await button(page, 'Split right').click();
  await button(page, 'Open script').first().click();
  // builder: Wait for the reopened script pane to release the SC15 lazy-load input lock before selecting a line.
  await expect(page.locator('.pm-script[contenteditable="true"]:not([inert]):visible')).toBeVisible();
  await line(page, target).click();
  await button(page, 'Relink to selection').click();
  const dialog = page.getByRole('dialog', { name: 'Relink shot' });
  await expect(dialog.getByText(target, { exact: true })).toBeVisible();
  return dialog;
}

test('S5 two members share live notes, then merge independent and competing offline edits', async ({ page, browser }) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Track');
  const { ctx, page: peer } = await member(page, browser, projectId, docId);
  try {
    await openShot(peer, 'Track');
    await notes(page).fill('Start End');
    await expect(notes(peer)).toHaveValue('Start End');
    await notes(peer).press('End');
    await peer.keyboard.insertText(' Live');
    await expect(notes(page)).toHaveValue('Start End Live');

    await setOffline(ctx, peer, projectId, true);
    await expect(summary(peer)).toContainText('Offline');
    await inspector(peer).getByLabel('Size').selectOption('CU');
    await setTitle(peer, 'Offline title');
    await notes(peer).press('Home');
    await peer.keyboard.insertText('Offline ');

    await inspector(page).getByLabel('Angle').selectOption('overhead');
    await setTitle(page, 'Later live title');
    await notes(page).press('End');
    await page.keyboard.insertText(' Online');
    await expect(notes(peer)).toHaveValue('Offline Start End Live');

    await setOffline(ctx, peer, projectId, false);
    for (const current of [page, peer]) {
      await expect(notes(current)).toHaveValue('Offline Start End Live Online', { timeout: 20_000 });
      await expect(inspector(current).getByLabel('Title')).toHaveValue('Later live title');
      await expect(inspector(current).getByLabel('Size')).toHaveValue('CU');
      await expect(inspector(current).getByLabel('Angle')).toHaveValue('overhead');
    }
  } finally { await ctx.close(); }
});

test('S3 S6 offline relink races with live review, reorder and deletion', async ({ page, browser }) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Master');
  await button(page, 'Go to script').click();
  await createShot(page, 'Insert');
  const { ctx, page: peer } = await member(page, browser, projectId, docId);
  try {
    await openShot(peer, 'Insert');
    const relink = await openRelink(peer, 'A car leaves.');
    await setOffline(ctx, peer, projectId, true);
    await expect(summary(peer)).toContainText('Offline');
    await relink.getByRole('button', { name: 'Relink', exact: true }).click();
    await expect(inspector(peer)).toContainText('EXT. STREET - NIGHT');

    await button(page, 'Go to script').click();
    await line(page, 'A car leaves.').click();
    await page.keyboard.press('End');
    await page.keyboard.insertText(' A horn sounds.');
    await button(page, 'Shot list').click();
    await button(page, 'Mark reviewed').click();
    await button(page, 'Move earlier').click();
    await expect(button(page, '1-1 Insert')).toBeVisible();

    await setOffline(ctx, peer, projectId, false);
    for (const current of [page, peer]) {
      await expect(inspector(current)).toContainText('EXT. STREET - NIGHT', { timeout: 20_000 });
      await expect(inspector(current)).toContainText('line edited');
      await expect(button(current, '2-1 Insert')).toHaveCount(1);
    }

    await setOffline(ctx, peer, projectId, true);
    await expect(summary(peer)).toContainText('Offline');
    await setTitle(peer, 'Offline rename');
    await button(page, 'Delete shot').click();
    await expect(button(page, 'Restore shot')).toBeVisible();
    await setOffline(ctx, peer, projectId, false);
    for (const current of [page, peer]) {
      await expect(button(current, 'Restore shot')).toBeVisible({ timeout: 20_000 });
      await expect(current.locator('.shot-rows:visible tbody tr').filter({ hasText: 'Offline rename' })).toHaveCount(1);
      await expect(summary(current)).toContainText('1 shot');
    }
  } finally { await ctx.close(); }
});

test('S3 review keeps an unresolved line visible in recovery', async ({ page }) => {
  const { docId } = await shotProject(page);
  const original = await page.request.get(`/api/docs/${docId}/export/json`);
  const scriptOnly = await original.body();
  await createShot(page, 'Missing source');
  const input = JSON.parse(scriptOnly.toString());
  input.document.blocks = input.document.blocks.filter((block: { runs?: { text: string }[] }) =>
    !block.runs?.some(run => run.text.includes('private action')));
  const response = await page.request.post(`/api/docs/${docId}/import`, { multipart: {
    file: { name: 'Missing-source.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(input)) },
  } });
  expect(response.ok(), await response.text()).toBe(true);
  await expect(inspector(page)).toContainText('source lines are unavailable');
  await button(page, 'Mark reviewed').click();
  await expect(inspector(page)).toContainText('source lines are unavailable');
  await expect(page.getByRole('heading', { name: 'Removed from script' })).toBeVisible();
  await expect(inspector(page)).not.toContainText('line deleted');
});

test('offline work cannot undo a restored shot-list snapshot', async ({ page, browser }, info) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Original');
  await expect(summary(page)).toContainText('Saved');
  const url = `/api/docs/${docId}`;
  const backup = await page.request.get(url + '/export/json');
  expect(backup.ok()).toBe(true);
  const bytes = await backup.body();
  expect(bytes.toString()).toContain('Original');

  const { ctx, page: peer } = await member(page, browser, projectId, docId);
  try {
    await openShot(peer, 'Original');
    await setOffline(ctx, peer, projectId, true);
    await expect(summary(peer)).toContainText('Offline');
    await notes(peer).fill('Stale offline notes');
    await button(peer, 'Duplicate shot').click();
    await expect(summary(peer)).toContainText('2 shots');
    await setTitle(page, 'Before restore');
    await expect(summary(page)).toContainText('Saved');

    const response = await page.request.post(url + '/import?mode=restore', { multipart: {
      file: { name: 'Local-backup.json', mimeType: 'application/json', buffer: bytes },
    } });
    expect(response.ok(), await response.text()).toBe(true);
    await expect(button(page, '1-1 Original')).toBeVisible();
    await expect(summary(page)).toContainText('1 shot');
    await setOffline(ctx, peer, projectId, false);
    await expect(summary(peer)).toContainText('Saved', { timeout: 20_000 });
    const csv = await page.request.get(url + '/shot-list/csv');
    const restored = await csv.text();
    await page.screenshot({ path: info.outputPath('after-offline-restore.png') });
    expect.soft(restored).not.toContain('Stale offline notes');
    expect.soft(restored).not.toContain('(copy)');
    await expect(summary(page)).toContainText('1 shot');
  } finally { await ctx.close(); }
});

test('S17 duplicate undo and redo restore local text and references while keeping a peer edit', async ({ page, browser }) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Master');
  await notes(page).fill('Continuity notes');
  const buffer = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'green' } }).png().toBuffer();
  await page.getByLabel('Add reference image').setInputFiles({ name: 'green.png', mimeType: 'image/png', buffer });
  const reference = inspector(page).locator('.shot-reference[src^="/api/"]');
  await expect(reference).toBeVisible();
  const src = await reference.getAttribute('src');
  await page.getByLabel('Image description').fill('Continuity frame');
  const { ctx, page: peer } = await member(page, browser, projectId, docId);
  try {
    await openShot(peer, 'Master');
    await expect(notes(peer)).toHaveValue('Continuity notes');
    await button(page, 'Duplicate shot').click();
    await expect(notes(page)).toHaveValue('Continuity notes');
    await inspector(peer).getByLabel('Angle').selectOption('overhead');
    await expect(summary(peer)).toContainText('2 shots');
    await expect(summary(peer)).toContainText('Saved');

    await page.keyboard.press('Control+z');
    await expect(summary(page)).toContainText('1 shot');
    await expect(summary(peer)).toContainText('1 shot');
    await expect(inspector(peer).getByLabel('Angle')).toHaveValue('overhead');
    await page.keyboard.press('Control+Shift+z');
    await expect(summary(peer)).toContainText('2 shots');
    await expect(notes(page)).toHaveValue('Continuity notes');
    await expect(reference).toHaveAttribute('src', src!);
    await expect(page.getByLabel('Image description')).toHaveValue('Continuity frame');
    await button(page, 'Go to script').click();
    await expect(page.locator('.pm-script:visible .shot-mark')).toContainText('private action');
    await expect(inspector(peer).getByLabel('Angle')).toHaveValue('overhead');
  } finally { await ctx.close(); }
});

test('S17 undoing a shot creation keeps a peer-edited shot available for recovery', async ({ page, browser }) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Master');
  const { ctx, page: peer } = await member(page, browser, projectId, docId);
  try {
    await openShot(peer, 'Master');
    await setTitle(peer, 'Peer coverage');
    await expect(inspector(page).getByLabel('Title')).toHaveValue('Peer coverage');
    await page.keyboard.press('Control+z');
    await expect(page.getByRole('heading', { name: 'Removed from script' })).toBeVisible();
    await expect(button(page, /Peer coverage$/)).toBeVisible();
  } finally { await ctx.close(); }
});

test('S18 split preserves selection and caret, then adapts to its own width', async ({ page }, info) => {
  await shotProject(page);
  await createShot(page, 'Master');
  await notes(page).fill('Start End');
  await button(page, 'Go to script').click();
  await createShot(page, 'Insert');
  await button(page, '1-1 Master').click();
  await button(page, 'Split right').click();
  await expect(inspector(page).getByLabel('Title')).toHaveCount(2);
  for (const title of await inspector(page).getByLabel('Title').all()) await expect(title).toHaveValue('Master');
  const left = notes(page).nth(0), right = notes(page).nth(1);
  await left.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(6, 6));
  await right.press('Home');
  await page.keyboard.insertText('Prefix ');
  await expect(left).toHaveValue('Prefix Start End');
  await expect.poll(() => left.evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe(13);
  await page.setViewportSize({ width: 820, height: 900 });
  await page.screenshot({ path: info.outputPath('split-820.png') });
  const views = page.locator('.shot-list:visible');
  for (const view of await views.all()) {
    const { clientWidth, scrollWidth } = await view.evaluate(el => ({
      clientWidth: el.clientWidth, scrollWidth: el.scrollWidth,
    }));
    expect(clientWidth).toBeLessThanOrEqual(420);
    expect.soft(scrollWidth, 'Only the table may need horizontal scrolling').toBeLessThanOrEqual(clientWidth);
    await expect(view.getByRole('button', { name: 'Export CSV (2)' })).toHaveCSS('min-height', '44px');
  }
  await button(page, '1-2 Insert').last().click();
  await expect(inspector(page).getByLabel('Title').first()).toHaveValue('Master');
  await expect(inspector(page).getByLabel('Title').last()).toHaveValue('Insert');
});

test('S17 Undo in focused notes removes local typing and preserves the peer insertion', async ({ page, browser }) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Master');
  await notes(page).fill('Start End');
  const { ctx, page: peer } = await member(page, browser, projectId, docId);
  try {
    await openShot(peer, 'Master');
    await expect(notes(peer)).toHaveValue('Start End');
    await notes(page).press('Home');
    await page.keyboard.insertText('Local ');
    await expect(notes(peer)).toHaveValue('Local Start End');
    await notes(peer).press('End');
    await peer.keyboard.insertText(' Remote');
    await expect(notes(page)).toHaveValue('Local Start End Remote');
    await expect(notes(page)).toBeFocused();
    await page.keyboard.press('Control+z');
    await expect(notes(page)).toHaveValue('Start End Remote');
    await expect(notes(peer)).toHaveValue('Start End Remote');
  } finally { await ctx.close(); }
});
