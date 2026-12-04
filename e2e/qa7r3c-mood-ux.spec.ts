import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import { newUserContext } from './helpers';
import { shotProject } from './fixtures/shots';

const workspace = (page: Page) => page.locator('.mb-workspace:visible').last();
const inspector = (page: Page) => workspace(page).locator('.mb-inspector');
const button = (page: Page, name: string) => workspace(page).getByRole('button', { name, exact: true });
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
async function png(name: string, background: string, width = 80, height = 60) {
  return {
    name: name + '.png',
    mimeType: 'image/png',
    buffer: await sharp({ create: { width, height, channels: 3, background } }).png().toBuffer(),
  };
}

async function command(page: Page, name: string) {
  await page.getByRole('button', { name: 'Command palette (Ctrl/Cmd+P)', exact: true }).click();
  const palette = dialog(page, 'Command palette');
  await palette.getByRole('combobox').fill(name);
  await palette.getByRole('option').filter({ hasText: name }).first().click();
  await expect(palette).toHaveCount(0);
}

async function createBoard(page: Page, name: string) {
  await command(page, 'New mood board');
  const form = dialog(page, 'New mood board');
  await form.getByLabel('Board name').fill(name);
  await form.getByRole('button', { name: 'Create mood board' }).click();
  await expect(workspace(page).getByRole('heading', { name, exact: true })).toBeVisible();
}

async function setField(page: Page, name: string, value: string) {
  const field = inspector(page).getByLabel(name, { exact: true });
  await field.fill(value);
  await field.press('Tab');
}

async function upload(page: Page, ...images: Awaited<ReturnType<typeof png>>[]) {
  await workspace(page).getByLabel('Choose board images').setInputFiles(images);
}


const shareDialog = (page: Page) => dialog(page, 'Export or share mood board');
const preview = (page: Page) => shareDialog(page).getByRole('region', { name: 'Release preview' });
const rights = (page: Page) => shareDialog(page).getByLabel('I have permission to share these images.');
const publish = (page: Page) => shareDialog(page).getByRole('button', { name: 'Publish and create link' });

test('viewer keeps exports but cannot revoke from an already open share dialog after demotion', async ({ page, browser }, testInfo) => {
  const { projectId, docId } = await shotProject(page);
  await createBoard(page, 'qa7r3c Role board');
  await workspace(page).getByLabel('Choose board images').setInputFiles(await png('Role reference', 'blue'));
  await expect(workspace(page).locator('.mb-preview img[src^="/api/"]')).toHaveCount(1);
  const email = 'qa7r3c-role-' + crypto.randomUUID() + '@example.test';
  const editor = await newUserContext(browser, 'Demoted coordinator', email);
  const project = '/api/projects/' + projectId;
  try {
    const added = await page.request.post(project + '/members', { data: { email, role: 'editor' } });
    expect(added.ok()).toBe(true);
    const { user } = await (await editor.page.request.get('/api/me')).json();
    await editor.page.goto('/p/' + projectId + '/d/' + docId);
    await command(editor.page, 'Open Mood Boards');
    const pane = workspace(editor.page);
    await pane.getByRole('button', { name: 'qa7r3c Role board', exact: true }).click();
    await pane.getByRole('button', { name: 'Details for Role reference' }).click();
    await pane.locator('.mb-inspector').getByLabel('Decorative image').check();
    await pane.getByRole('button', { name: 'Export or share' }).click();
    const dialog = shareDialog(editor.page);
    await dialog.getByRole('button', { name: 'Preview selection' }).click();
    await expect(preview(editor.page)).toContainText('Role reference');
    await rights(editor.page).check();
    await publish(editor.page).click();
    await expect(dialog.getByLabel('Share URL')).toBeVisible();
    const grantList = editor.page.waitForResponse(response =>
      response.url().endsWith('/releases') && response.request().method() === 'GET' && response.ok());
    await dialog.getByRole('button', { name: 'Manage links' }).click();
    const { grants: [grant] } = await (await grantList).json();
    const revoke = dialog.getByRole('button', { name: 'Revoke link' });
    await revoke.focus();
    await expect(revoke).toBeFocused();
    expect((await page.request.patch(project + '/members/' + user.id, { data: { role: 'viewer' } })).ok()).toBe(true);
    await expect(publish(editor.page)).toHaveCount(0);
    await expect(revoke).toHaveCount(0);
    await editor.page.screenshot({ path: testInfo.outputPath('demotion.png') });
    console.log('qa7r3c focus after demotion:', await editor.page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      return el ? el.tagName + ' ' + (el.getAttribute('aria-label') || el.textContent || '').slice(0, 40) : 'none';
    }));
    await expect.soft.poll(() => dialog.evaluate(el => el.contains(document.activeElement)),
      { message: 'Focus stays inside the open dialog after Revoke is removed', timeout: 1200 }).toBe(true);
    expect((await editor.page.request.delete(project + '/moodboards/grants/' + grant.id)).status()).toBe(403);
    await dialog.getByRole('button', { name: 'Preview selection' }).click();
    await expect(dialog.getByRole('status')).toContainText('Preview updated');
    for (const label of ['Download CSV', 'Download PDF']) {
      expect((await editor.page.request.get((await dialog.getByRole('link', { name: label }).getAttribute('href'))!)).status()).toBe(200);
    }
  } finally { await editor.ctx.close(); }
});

test('a peer’s image and metadata can be restored after the author undoes card creation', async ({ page, browser }, info) => {
  const { projectId, docId } = await shotProject(page);
  await createBoard(page, 'Shared references');
  const ownerBoard = page.locator('.mb-workspace:visible');
  const invite = await page.request.post('/api/projects/' + projectId + '/invites', { data: { role: 'editor' } });
  expect(invite.ok()).toBe(true);
  const { token } = await invite.json();
  const editor = await newUserContext(browser, 'Reference editor', 'qa7r3c-' + Date.now() + '@example.com');
  let releaseUpload!: () => void;
  let markStarted!: () => void;
  const requested = new Promise<void>(resolve => { markStarted = resolve; });
  const held = new Promise<void>(resolve => { releaseUpload = resolve; });
  const png = async (name: string, background: string) => ({
    name, mimeType: 'image/png',
    buffer: await sharp({ create: { width: 20, height: 10, channels: 3, background } }).png().toBuffer(),
  });
  try {
    const accepted = await editor.page.request.post('/api/invites/' + token + '/accept');
    expect(accepted.ok()).toBe(true);
    await editor.page.goto('/p/' + projectId + '/d/' + docId);
    await editor.page.getByRole('tab', { name: 'Mood Boards', exact: true }).click();
    await editor.page.getByRole('button', { name: 'Shared references', exact: true }).click();
    const peerBoard = editor.page.locator('.mb-workspace:visible');

    await page.route('**/production-media', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      const response = await route.fetch();
      markStarted();
      await held;
      await route.fulfill({ response });
    });
    await ownerBoard.getByLabel('Choose board images').setInputFiles(await png('Shared photo.png', 'red'));
    await requested;
    await peerBoard.getByRole('button', { name: 'Details for Shared photo' }).click();
    await peerBoard.getByLabel('Choose replacement image').setInputFiles(await png('Replacement.png', 'blue'));
    await expect(peerBoard.locator('.mb-preview img[src^="/api/"]')).toHaveCount(1);
    await setField(editor.page, 'Card title', 'Peer doorway');
    await setField(editor.page, 'Alt text', 'Blue-painted doorway');
    await setField(editor.page, 'Attribution', 'Peer scout');
    await expect(ownerBoard.getByRole('button', { name: 'Details for Peer doorway' })).toBeVisible();
    releaseUpload();
    // builder: Both uploads now attach as choices. Let the held upload finish before undoing creation.
    await expect(ownerBoard.getByText('Images queued for upload')).toHaveCount(0);
    await expect(ownerBoard.locator('.mb-preview img[src^="/api/"]')).toHaveCount(1);

    // builder: Undo the completed local upload first, then undo the card's creation.
    await ownerBoard.getByRole('button', { name: 'Details for Peer doorway' }).press('Control+z');
    await ownerBoard.getByRole('button', { name: 'Details for Peer doorway' }).press('Control+z');
    await expect(peerBoard.getByRole('button', { name: 'Details for Peer doorway' })).toHaveCount(0);
    await ownerBoard.getByRole('button', { name: 'All mood boards' }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await ownerBoard.getByText(/Cards needing board recovery/).click();
    const entry = ownerBoard.locator('li').filter({ has: page.locator('img[src^="/api/"]') });
    await expect(entry).toHaveCount(1);
    await expect(entry).toContainText('Peer doorway');
    await expect(entry).toContainText('Peer scout');
    await expect(entry.getByRole('img', { name: 'Blue-painted doorway' })).toBeVisible();
    await expect.poll(() => entry.locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
    await page.screenshot({ path: info.outputPath('image-recovery.png') });
    // builder: Follow the recovery action through to the original card and verify its metadata.
    const recover = entry.getByRole('button', { name: 'Restore to board…' });
    await expect(recover, 'The surviving image can be restored to a board').toBeVisible();
    await recover.click();
    await page.getByRole('dialog', { name: 'Restore card to board' }).getByRole('button', { name: 'Restore card' }).click();
    await expect(ownerBoard.getByRole('heading', { name: 'Peer doorway' })).toBeVisible();
    await expect(ownerBoard.getByLabel('Attribution')).toHaveValue('Peer scout');
    await ownerBoard.getByRole('button', { name: 'Back to cards' }).click();
    await expect(ownerBoard.getByRole('img', { name: 'Blue-painted doorway' })).toBeVisible();
  } finally {
    releaseUpload();
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await editor.ctx.close();
  }
});

for (const theme of ['light', 'dark']) {
  test('Mood Boards user sweep in ' + theme, async ({ page }, info) => {
    await shotProject(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    if (await page.locator('html').getAttribute('data-theme') !== theme) await command(page, 'Toggle light/dark theme');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await createBoard(page, 'Location references');
    await upload(page, await png('Blue doorway', 'blue', 800, 120), await png('Red brick', 'red', 120, 800));
    const images = workspace(page).locator('.mb-preview img[src^="/api/"]');
    await expect(images).toHaveCount(2);
    await button(page, 'Add section').click();
    await dialog(page, 'Add section').getByLabel('Section title').fill('Exterior');
    await dialog(page, 'Add section').getByRole('button', { name: 'Add section' }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    const details = button(page, 'Details for Blue doorway');
    await details.press('Shift+F10');
    await page.getByRole('menuitem', { name: 'Move to Exterior' }).press('Enter');
    await expect(details).toBeFocused();
    await details.press('Enter');
    const caption = 'North entrance. ' + 'weatheredpaint'.repeat(32);
    await inspector(page).getByRole('textbox', { name: /caption/ }).fill(caption);
    await setField(page, 'Alt text', 'Blue wooden door');
    await setField(page, 'Attribution', 'Location scout');
    await setField(page, 'Source URL', 'https://example.com/location');
    await page.screenshot({ path: info.outputPath('details-' + theme + '.png') });
    await expectAxe(page, '.mb-inspector');
    await inspector(page).getByRole('button', { name: 'Back to cards' }).press('Enter');
    await expect(details).toBeFocused();
    await details.scrollIntoViewIfNeeded();
    await expect(workspace(page)).toContainText(caption);
    await page.screenshot({ path: info.outputPath('grid-' + theme + '.png') });
    await expectAxe(page, '.mb-workspace');

    const opener = button(page, 'Preview Blue doorway');
    for (const control of ['Close', 'Previous image', 'Next image']) {
      await opener.press('Enter');
      await dialog(page, 'Blue doorway').getByRole('button', { name: control, exact: true }).focus();
      await page.keyboard.press('ArrowLeft');
      await expect(dialog(page, 'Red brick')).toBeVisible();
      await page.keyboard.press('ArrowRight');
      await expect(dialog(page, 'Blue doorway')).toBeVisible();
      if (control === 'Close') {
        await page.screenshot({ path: info.outputPath('lightbox-' + theme + '.png'), animations: 'disabled' });
        await expectAxe(page, '.modal');
      }
      await page.keyboard.press('Escape');
      await expect(opener).toBeFocused();
    }

    await button(page, 'Export or share').click();
    await shareDialog(page).getByLabel('Red brick', { exact: true }).uncheck();
    await shareDialog(page).getByRole('button', { name: 'Preview selection' }).click();
    await expect(preview(page).getByRole('img', { name: 'Blue wooden door' })).toBeVisible();
    await expect(preview(page)).toContainText(caption);
    await expect(preview(page)).toContainText('Location scout');
    await expect(preview(page).getByRole('listitem')).toHaveCount(2);
    await page.screenshot({ path: info.outputPath('release-' + theme + '.png') });
    await expectAxe(page, '.modal');
    for (const label of ['Download CSV', 'Download PDF']) {
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        shareDialog(page).getByRole('link', { name: label }).click(),
      ]);
      const file = await download.path();
      expect(file).toBeTruthy();
      const contents = label.endsWith('CSV') ? await readFile(file!, 'utf8')
        : execFileSync('pdftotext', [file!, '-'], { encoding: 'utf8' });
      expect(contents).toMatch(/Exterior[\s\S]*Blue doorway[\s\S]*North entrance\./);
      expect(contents).not.toContain('Red brick');
    }
    await rights(page).check();
    await publish(page).press('Enter');
    const url = await shareDialog(page).getByLabel('Share URL').inputValue();
    const publicContext = await page.context().browser()!.newContext({ viewport: { width: 390, height: 844 } });
    try {
      const publicPage = await publicContext.newPage();
      await publicPage.goto(url);
      await expect(publicPage.getByRole('img', { name: 'Blue wooden door' })).toBeVisible();
      await expect(publicPage.locator('.mb-public')).toContainText(caption);
      await expect(publicPage.locator('.mb-public')).not.toContainText('Red brick');
    } finally {
      await publicContext.close();
    }
  });
}

async function expectAxe(page: Page, selector: string) {
  const { violations } = await new AxeBuilder({ page }).include(selector).analyze();
  expect.soft(violations.map(({ id, nodes }) => ({ id, targets: nodes.map(node => node.target) })), selector).toEqual([]);
}

for (const choice of ['Keep', 'Use']) {
  test(choice + ' resolves the two upload choices on both editors', async ({ page, browser }, info) => {
    const { projectId, docId } = await shotProject(page);
    await createBoard(page, 'Concurrent references');
    await upload(page, await png('Original doorway', 'black'));
    const picture = (p: Page) => workspace(p).locator('.mb-preview img[src^="/api/"]');
    const original = await picture(page).getAttribute('src');
    const email = 'qa7r3c-choice-' + crypto.randomUUID() + '@example.test';
    const peer = await newUserContext(browser, 'Second scout', email);
    const project = '/api/projects/' + projectId;
    try {
      expect((await page.request.post(project + '/members', { data: { email, role: 'editor' } })).ok()).toBe(true);
      // Hold the first editor's outgoing sync frames while keeping HTTP uploads online.
      let partition = false;
      const buffered: Array<() => void> = [];
      await page.routeWebSocket('**/collab*', socket => {
        const server = socket.connectToServer();
        socket.onMessage(message => {
          if (partition) buffered.push(() => server.send(message));
          else server.send(message);
        });
      });
      await page.reload();
      await expect(picture(page)).toHaveAttribute('src', original!);
      await peer.page.goto('/p/' + projectId + '/d/' + docId);
      await command(peer.page, 'Open Mood Boards');
      await button(peer.page, 'Concurrent references').click();
      await expect(picture(peer.page)).toHaveAttribute('src', original!);

      for (const editor of [page, peer.page]) await button(editor, 'Details for Original doorway').click();
      partition = true;
      const replace = async (editor: Page, name: string, color: string) => {
        await inspector(editor).getByLabel('Choose replacement image').setInputFiles(await png(name, color));
        await expect.poll(() => picture(editor).getAttribute('src')).not.toBe(original);
        return picture(editor).getAttribute('src');
      };
      const older = await replace(page, 'Red door', 'red');
      await expect(picture(peer.page)).toHaveAttribute('src', original!);
      const newer = await replace(peer.page, 'Blue door', 'blue');
      partition = false;
      buffered.splice(0).forEach(send => send());
      const keep = inspector(page).getByRole('button', { name: /^Keep current image/i });
      const use = inspector(page).getByRole('button', { name: /^Use image/i });
      await expect(keep).toBeVisible();
      await expect(use).toBeVisible();
      await expect(picture(page)).toHaveAttribute('src', newer!);
      await expect(picture(peer.page)).toHaveAttribute('src', newer!);
      await page.setViewportSize({ width: 390, height: 844 });
    await keep.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath('competing-images.png') });
      await expect.soft(inspector(page).getByText(/Red door|Blue door/).or(inspector(page).locator('.conflict-item img')).first(),
        'The alternative is identified by a thumbnail or uploaded filename').toBeVisible({ timeout: 1000 });
      await (choice === 'Keep' ? keep : use).press('Enter');
      for (const editor of [page, peer.page]) {
        await expect(picture(editor)).toHaveAttribute('src', (choice === 'Keep' ? newer : older)!);
        await expect(inspector(editor).getByText('Conflicting image', { exact: true })).toHaveCount(0);
      }
    } finally {
      await peer.ctx.close();
    }
  });
}

test('live demotion closes an already open card edit menu and returns focus', async ({ page, browser }, info) => {
  const { projectId, docId } = await shotProject(page);
  await createBoard(page, 'Card menu role');
  await upload(page, await png('Role still', 'orange'));
  await expect(workspace(page).locator('.mb-preview img[src^="/api/"]')).toHaveCount(1);
  const email = 'qa7r3c-menu-role-' + crypto.randomUUID() + '@example.test';
  const peer = await newUserContext(browser, 'Card editor', email);
  const project = '/api/projects/' + projectId;
  try {
    expect((await page.request.post(project + '/members', { data: { email, role: 'editor' } })).ok()).toBe(true);
    const { user } = await (await peer.page.request.get('/api/me')).json();
    await peer.page.goto('/p/' + projectId + '/d/' + docId);
    await command(peer.page, 'Open Mood Boards');
    await button(peer.page, 'Card menu role').click();
    const details = button(peer.page, 'Details for Role still');
    await details.press('Shift+F10');
    const menu = peer.page.getByRole('menu', { name: 'Card actions' });
    await expect(menu.getByRole('menuitem', { name: 'Delete card' })).toBeFocused();
    expect((await page.request.patch(project + '/members/' + user.id, { data: { role: 'viewer' } })).ok()).toBe(true);
    await expect(button(peer.page, 'Add images')).toHaveCount(0);
    await peer.page.screenshot({ path: info.outputPath('card-menu-after-demotion.png') });
    await expect.soft(menu).toHaveCount(0, { timeout: 1200 });
    await expect.soft(details).toBeFocused({ timeout: 1200 });
    if (await menu.isVisible()) await menu.getByRole('menuitem', { name: 'Delete card' }).press('Enter');
    await expect(details).toBeVisible();
  } finally {
    await peer.ctx.close();
  }
});

for (const theme of ['light', 'dark']) {
  test('card actions menu passes axe in ' + theme, async ({ page }, info) => {
    await shotProject(page);
    if (await page.locator('html').getAttribute('data-theme') !== theme) await command(page, 'Toggle light/dark theme');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await createBoard(page, 'Menu contrast');
    await upload(page, await png('Contrast still', 'green'));
    await button(page, 'Add section').click();
    await dialog(page, 'Add section').getByLabel('Section title').fill('Exterior');
    await dialog(page, 'Add section').getByRole('button', { name: 'Add section' }).click();
    await button(page, 'Details for Contrast still').press('Shift+F10');
    const menu = page.getByRole('menu', { name: 'Card actions' });
    await expect(menu).toBeVisible();
    await page.screenshot({ path: info.outputPath('card-menu-' + theme + '.png') });
    await expectAxe(page, '[role=menu]');
  });
}
