import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { chromium, expect, test, type Page, type TestInfo } from '@playwright/test';
import sharp from 'sharp';
import { newUserContext } from './helpers';
import { shotProject } from './fixtures/shots';

const workspace = (page: Page) => page.locator('.mb-workspace:visible').last();
const inspector = (page: Page) => workspace(page).locator('.mb-inspector');
const button = (page: Page, name: string) => workspace(page).getByRole('button', { name, exact: true });
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
const card = (page: Page, name: string) =>
  workspace(page).locator('[data-card-id]').filter({ has: page.getByRole('button', { name: 'Details for ' + name, exact: true }) });
const caption = (page: Page) => inspector(page).getByRole('textbox', { name: /caption/ });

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

async function shot(page: Page, info: TestInfo, name: string) {
  const path = info.outputPath(name + '.png');
  if (page.viewportSize()) {
    await page.screenshot({ path, animations: 'disabled' });
    return;
  }
  const cdp = await page.context().newCDPSession(page);
  try {
    const { data } = await cdp.send('Page.captureScreenshot', { captureBeyondViewport: false });
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, Buffer.from(data, 'base64'));
  } finally {
    await cdp.detach();
  }
}

async function scan(page: Page, selector: string) {
  const { violations } = await new AxeBuilder({ page }).include(selector).analyze();
  expect.soft(violations.map(({ id, nodes }) => ({ id, targets: nodes.map(node => node.target) })), selector).toEqual([]);
}

async function move(page: Page, name: string, action: string) {
  const details = button(page, 'Details for ' + name);
  await details.press('Shift+F10');
  await page.getByRole('menuitem', { name: action, exact: true }).press('Enter');
  await expect(details).toBeFocused();
}

async function download(page: Page, share: ReturnType<typeof dialog>, kind: string, filename: string) {
  const ready = page.waitForEvent('download');
  await share.getByRole('link', { name: 'Download ' + kind }).click();
  await (await ready).saveAs(filename);
  return readFileSync(filename);
}

test('paste, accessible metadata, keyboard moves, recovery, release selection and actual PDF/CSV downloads', async ({ page }, info) => {
  await shotProject(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await createBoard(page, 'Reference wall');
  await expect(workspace(page)).toContainText('Add images or paste them here');
  await upload(page, { name: 'broken.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg/>') });
  await expect(workspace(page).getByRole('alert')).toContainText('Choose still JPEG, PNG or WebP');

  await upload(page, await png('Tall portrait', '#b95328', 100, 900), await png('Exclude me', '#26815a'));
  const wide = await png('DSC_0009', '#4357ad', 900, 100);
  await workspace(page).focus();
  await page.evaluate(({ bytes, name }) => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array(bytes)], name, { type: 'image/png' }));
    document.activeElement?.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, { bytes: [...wide.buffer], name: wide.name });
  await expect(workspace(page).locator('.mb-preview img[src^="/api/"]')).toHaveCount(3);

  await button(page, 'Details for DSC_0009').click();
  await expect(inspector(page).getByRole('button', { name: 'Back to cards' })).toBeFocused();
  await expect(inspector(page).getByLabel('Alt text')).toHaveValue('');
  await expect(inspector(page).getByLabel('Decorative image')).not.toBeChecked();
  const long = 'Café Ελληνικά Кириллица 日本語 ' + 'wrapme'.repeat(72) + ' ENDWIDE';
  await caption(page).fill(long);
  await setField(page, 'Alt text', 'Wide blue reference strip');
  await setField(page, 'Attribution', 'Renée Camera');
  await setField(page, 'Source URL', 'https://example.test/photo');
  await inspector(page).getByRole('button', { name: 'Back to cards' }).click();
  await expect(card(page, 'DSC_0009').locator('img')).toHaveAttribute('alt', 'Wide blue reference strip');

  await button(page, 'Details for Tall portrait').click();
  await inspector(page).getByLabel('Decorative image').check();
  await caption(page).fill('Tall caption');
  await inspector(page).getByRole('button', { name: 'Back to cards' }).click();
  await expect(card(page, 'Tall portrait').locator('img')).toHaveAttribute('alt', '');

  await move(page, 'DSC_0009', 'Move before previous card');
  await move(page, 'DSC_0009', 'Move before previous card');
  await expect(workspace(page).locator('.mb-grid .mb-card-control')).toHaveText(['DSC_0009', 'Tall portrait', 'Exclude me']);
  expect(await card(page, 'DSC_0009').evaluate(el => getComputedStyle(el).animationName)).toBe('none');
  await button(page, 'Add section').click();
  await dialog(page, 'Add section').getByLabel('Section title').fill('Portraits');
  await dialog(page, 'Add section').getByRole('button', { name: 'Add section' }).click();
  await move(page, 'Tall portrait', 'Move to Portraits');
  await button(page, 'Details for Portraits').press('Shift+F10');
  await page.getByRole('menuitem', { name: 'Delete section' }).press('Enter');
  await expect(card(page, 'Tall portrait')).toContainText('Needs recovery');
  await expect(card(page, 'Tall portrait')).toContainText('Tall caption');
  await expect(card(page, 'Tall portrait').locator('img[src^="/api/"]')).toBeVisible();
  await move(page, 'Tall portrait', 'Move to board');

  const opener = button(page, 'Preview DSC_0009');
  await opener.press('Enter');
  await expect(dialog(page, 'DSC_0009').getByRole('button', { name: 'Previous image' })).toBeVisible();
  await expect(dialog(page, 'DSC_0009').getByRole('button', { name: 'Next image' })).toBeVisible();
  for (const key of ['Tab', 'Tab', 'Tab', 'Tab', 'Shift+Tab']) {
    await page.keyboard.press(key);
    await expect(dialog(page, 'DSC_0009').locator(':focus')).toBeVisible();
  }
  await shot(page, info, 'lightbox');
  await page.keyboard.press('ArrowRight');
  await expect(dialog(page, 'Exclude me')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(opener).toBeFocused();

  await button(page, 'Export or share').click();
  const share = dialog(page, 'Export or share mood board');
  await expect(share).toContainText('Finish, describe or exclude Exclude me');
  await share.getByLabel('Exclude me', { exact: true }).uncheck();
  await share.getByRole('button', { name: 'Preview selection' }).click();
  const preview = share.getByRole('region', { name: 'Release preview' });
  // builder: The preview now includes the public attribution and source link alongside the original ordered titles and captions.
  const previewImage = preview.getByRole('img', { name: 'Wide blue reference strip' });
  await expect(previewImage).toBeVisible();
  await expect.poll(() => previewImage.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await expect(preview.getByRole('link', { name: 'Image source' })).toHaveAttribute('href', 'https://example.test/photo');
  await expect(preview.getByRole('listitem')).toHaveText(['DSC_0009' + long + 'Renée CameraImage source', 'Tall portraitTall caption']);
  const publish = share.getByRole('button', { name: 'Publish and create link' });
  await expect(publish).toHaveAttribute('aria-disabled', 'true');
  await share.getByLabel('I have permission to share these images.').check();
  await expect(publish).toHaveAttribute('aria-disabled', 'false');
  await shot(page, info, 'release-selection');

  const csv = (await download(page, share, 'CSV', info.outputPath('reference.csv'))).toString();
  expect(csv).toMatch(/DSC_0009[\s\S]*ENDWIDE[\s\S]*Tall portrait[\s\S]*Tall caption/);
  expect(csv).toContain(long);
  expect(csv).toContain('Renée Camera');
  expect(csv).not.toContain('Exclude me');

  const pdfFile = info.outputPath('reference.pdf');
  const pdf = await download(page, share, 'PDF', pdfFile);
  const plain = execFileSync('pdftotext', ['-', '-'], { input: pdf }).toString();
  execFileSync('pdftoppm', ['-r', '100', '-png', pdfFile, info.outputPath('pdf-page')]);
  expect(plain).toMatch(/DSC_0009[\s\S]*ENDWIDE[\s\S]*Tall portrait[\s\S]*Tall caption/);
  expect(plain).toContain('Renée Camera');
  expect.soft(plain).toContain('日本語');
  expect(plain).toContain('Ελληνικά Кириллица');
  expect(plain).not.toContain('Exclude me');
});

test('offline reload, upload failure retry and cancel, and replacement of an in-flight image', async ({ page, context }, info) => {
  await shotProject(page);
  await createBoard(page, 'Queue');
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  await context.setOffline(true);
  try {
    await upload(page, await png('Offline retry', 'red'), await png('Offline cancel', 'blue'));
    await expect(workspace(page).getByText('Upload pending', { exact: true })).toHaveCount(2);
    await expect(workspace(page).locator('.mb-notices')).toContainText('Images queued for upload');
    await page.reload();
    await expect(workspace(page).getByText('Upload pending', { exact: true })).toHaveCount(2);
    await expect(workspace(page).locator('.mb-notices')).toContainText('Images queued for upload');
    await expect(card(page, 'Offline retry').locator('img[src^="blob:"]')).toBeVisible();
    await shot(page, info, 'offline-queue');
    await card(page, 'Offline cancel').getByRole('button', { name: 'Cancel upload' }).click();
    await expect(card(page, 'Offline cancel')).toContainText('Image unavailable');
    await page.route('**/production-media', route => route.fulfill({ status: 503, json: { error: 'Temporary upload failure' } }), { times: 1 });
  } finally {
    await context.setOffline(false);
  }
  const retry = card(page, 'Offline retry').getByRole('button', { name: 'Retry upload' });
  await expect(retry).toBeVisible();
  await expect(card(page, 'Offline retry')).toContainText('Temporary upload failure');
  await expect(card(page, 'Offline retry').getByRole('button', { name: 'Cancel upload' })).toBeVisible();
  await shot(page, info, 'failed-upload');
  await retry.click();
  await expect(card(page, 'Offline retry').locator('img[src^="/api/"]')).toBeVisible();
  await expect(workspace(page).locator('.mb-notices')).not.toContainText('Images queued for upload');

  const path = '**/production-media';
  let unhold!: () => void;
  const held = new Promise<void>(resolve => { unhold = resolve; });
  let captured!: (id: string) => void;
  const first = new Promise<string>(resolve => { captured = resolve; });
  await page.route(path, async route => {
    const response = await route.fetch();
    captured((await response.json()).assetId);
    await held;
    await route.fulfill({ response }).catch(() => {});
  }, { times: 1 });
  try {
    await upload(page, await png('Replace while pending', 'gold'));
    const original = await first;
    await button(page, 'Details for Replace while pending').click();
    await caption(page).fill('Keep this caption');
    await inspector(page).getByLabel('Choose replacement image').setInputFiles(await png('Replacement', 'purple'));
    const preview = card(page, 'Replace while pending').locator('img[src^="/api/"]');
    await expect(preview).toBeVisible();
    const replacement = await preview.getAttribute('src');
    expect(replacement).not.toContain(original);
    unhold();
    await inspector(page).getByRole('button', { name: 'Back to cards' }).click();
    await expect(card(page, 'Replace while pending')).toContainText('Keep this caption');
    await expect(workspace(page).locator('.mb-notices')).not.toContainText('Images queued for upload');
    await expect(preview).toHaveAttribute('src', replacement!);
  } finally {
    unhold();
  }
});

test('390px detail return preserves real scroll and focus in both themes', async ({ page }, info) => {
  await shotProject(page);
  await createBoard(page, 'Narrow board');
  await upload(page, ...await Promise.all(Array.from({ length: 7 }, (_, i) => png('Reference ' + i, '#6438a1', 80 + i))));
  await expect(workspace(page).locator('.mb-preview img[src^="/api/"]')).toHaveCount(7);
  await page.setViewportSize({ width: 390, height: 844 });
  const opener = button(page, 'Details for Reference 4');
  for (const theme of ['light', 'dark']) {
    if (await page.locator('html').getAttribute('data-theme') !== theme) await command(page, 'Toggle light/dark theme');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await opener.scrollIntoViewIfNeeded();
    const before = await workspace(page).evaluate(el => el.scrollTop);
    expect(before).toBeGreaterThan(500);
    await opener.click();
    await expect(inspector(page).getByRole('button', { name: 'Back to cards' })).toBeFocused();
    await shot(page, info, 'mobile-details-' + theme);
    await scan(page, '.mb-inspector');
    await inspector(page).getByRole('button', { name: 'Back to cards' }).press('Enter');
    await expect(opener).toBeFocused();
    await expect.poll(async () => Math.abs(before - await workspace(page).evaluate(el => el.scrollTop))).toBeLessThanOrEqual(2);
    await expect(opener).toBeInViewport();
    await shot(page, info, 'mobile-return-' + theme);
    await scan(page, '.mb-workspace');
  }
});

test('native Chromium 200% zoom with split inspectors in both themes', async ({}, info) => {
  const profile = mkdtempSync(join(info.project.outputDir, 'native-zoom-'));
  try {
    const context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium', viewport: null, args: ['--window-size=1400,900'],
      baseURL: info.project.use.baseURL, serviceWorkers: 'block',
    });
    try {
      const page = context.pages()[0];
      await shotProject(page);
      await createBoard(page, 'Split board');
      await upload(page, await png('Reference', '#b95328'));
      await button(page, 'Details for Reference').click();
      await page.getByRole('button', { name: 'Split right', exact: true }).click();
      await expect(page.locator('.mb-inspector:visible')).toHaveCount(2);
      await zoomTo200(page);
      for (const theme of ['light', 'dark']) {
        if (await page.locator('html').getAttribute('data-theme') !== theme) await command(page, 'Toggle light/dark theme');
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await caption(page).fill('Both panes, ' + theme);
        await expect(page.locator('.mb-inspector').first().getByRole('textbox', { name: /caption/ })).toHaveValue('Both panes, ' + theme);
        await shot(page, info, 'zoom-' + theme);
        for (const pane of await page.locator('.mb-workspace:visible').all()) {
          expect.soft(await pane.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
        }
        await scan(page, '.mb-workspace');
      }
    } finally {
      await context.close();
    }
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
});

test('built view chunk Retry and open dialogs survive reconnect', async ({ browser }, info) => {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  try {
    const page = await context.newPage();
    await shotProject(page);
    const dir = 'apps/web/dist/assets';
    const files = readdirSync(dir).filter(file => /^View-.*\.js$/.test(file) && readFileSync(join(dir, file), 'utf8').includes('mb-workspace'));
    expect(files).toHaveLength(1);
    const pattern = '**/assets/' + files[0] + '*';
    await page.route(pattern, route => route.abort());
    await command(page, 'Open Mood Boards');
    const retry = page.locator('.active-leaf').getByRole('button', { name: 'Retry', exact: true });
    await expect(retry).toBeVisible();
    await shot(page, info, 'lazy-retry');
    await page.unroute(pattern);
    await retry.press('Enter');
    await expect(workspace(page)).toContainText('No mood boards to show.');

    await createBoard(page, 'Reconnect wall');
    await upload(page, await png('Offline poster', 'coral'));
    await expect(card(page, 'Offline poster').locator('img[src^="/api/"]')).toBeVisible();
    await button(page, 'Add section').click();
    const form = dialog(page, 'Add section');
    const title = form.getByLabel('Section title');
    await title.fill('Held draft');
    const cycle = async () => {
      await context.setOffline(true);
      await expect(page.getByText('Offline: saved on this device', { exact: true })).toBeVisible();
      await context.setOffline(false);
      await expect(page.getByText('Saved & synced').first()).toBeVisible();
    };
    await cycle();
    await expect(title).toHaveValue('Held draft');
    await expect(title).toBeFocused();
    await title.press('Enter');
    await expect(form).toHaveCount(0);

    await button(page, 'Export or share').click();
    const release = dialog(page, 'Export or share mood board');
    await release.getByLabel('Held draft', { exact: true }).uncheck();
    await context.setOffline(true);
    try {
      await release.getByRole('button', { name: 'Preview selection' }).click();
      await expect(release.getByRole('button', { name: 'Retry preview' })).toBeVisible();
      await shot(page, info, 'offline-release');
    } finally {
      await context.setOffline(false);
    }
    await expect(release.getByLabel('Held draft', { exact: true })).not.toBeChecked();
    await release.getByRole('button', { name: 'Retry preview' }).click();
    await expect(release.getByRole('region', { name: 'Release preview' })).toContainText('Offline poster');
    await release.getByRole('button', { name: 'Close', exact: true }).click();

    await button(page, 'Private archive').click();
    const archive = dialog(page, 'Mood Boards archive');
    await cycle();
    await expect(archive).toBeVisible();
    await archive.getByRole('button', { name: 'Close', exact: true }).press('Enter');
    await expect(button(page, 'Private archive')).toBeFocused();
  } finally {
    await context.close();
  }
});

test('a failed thumbnail recovers after reconnect without reopening the board', async ({ browser }, info) => {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  try {
    const page = await context.newPage();
    await shotProject(page);
    await createBoard(page, 'Thumbnail recovery');
    const thumb = /\/production-media\/[^/?]+\?variant=thumb$/;
    const request = page.waitForRequest(thumb);
    await page.route(thumb, route => route.abort('internetdisconnected'), { times: 1 });
    await upload(page, await png('Recoverable image', 'steelblue'));
    const imageUrl = (await request).url();
    const imageCard = card(page, 'Recoverable image');
    await expect(imageCard).toContainText('Image unavailable');
    const retry = imageCard.getByRole('button', { name: 'Retry', exact: true });
    await expect(retry).toBeVisible();
    await shot(page, info, 'thumbnail-retry-action');
    await context.setOffline(true);
    await expect(page.getByText('Offline: saved on this device', { exact: true })).toBeVisible();
    await context.setOffline(false);
    await expect(page.getByText('Saved & synced', { exact: true })).toBeVisible();
    expect((await page.request.get(imageUrl)).ok()).toBe(true);
    await shot(page, info, 'thumbnail-after-reconnect');
    await expect.poll(() => imageCard.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);

    await page.route(thumb, route => route.abort('failed'), { times: 1 });
    await upload(page, await png('Manually recovered', 'darkorange'));
    const manual = card(page, 'Manually recovered');
    await manual.getByRole('button', { name: 'Retry', exact: true }).press('Enter');
    await expect.poll(() => manual.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  } finally {
    await context.close();
  }
});

test('native clipboard paste clears the queue notice when the image attaches', async ({ page, context }, info) => {
  await shotProject(page);
  await createBoard(page, 'Clipboard wall');
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const image = await png('Clipboard', '#26815a');
  await page.evaluate(async bytes => {
    const file = new Blob([new Uint8Array(bytes)], { type: 'image/png' });
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': file })]);
  }, [...image.buffer]);
  await workspace(page).focus();
  await page.keyboard.press('Control+v');
  const preview = workspace(page).locator('.mb-preview img[src^="/api/"]');
  await expect(preview).toHaveCount(1);
  await expect(preview).toHaveAttribute('alt', '');
  await expect(workspace(page).getByRole('button', { name: 'Cancel upload' })).toHaveCount(0);
  await shot(page, info, 'attached-with-queue-notice');
  await expect(workspace(page).locator('.mb-notices')).not.toContainText('Images queued for upload');
});

test('viewer reviews a decoded image and downloads the selected exports', async ({ page, browser }, info) => {
  const { projectId, docId } = await shotProject(page);
  await createBoard(page, 'Viewer references');
  await upload(page, await png('Stone facade', 'steelblue'), await png('Private reference', 'orange'));
  await expect(workspace(page).locator('.mb-preview img[src^="/api/"]')).toHaveCount(2);
  await button(page, 'Details for Stone facade').press('Enter');
  await setField(page, 'Alt text', 'Blue stone facade');
  await setField(page, 'Attribution', 'Location team');
  await caption(page).fill('Keep the facade');
  await inspector(page).getByRole('button', { name: 'Back to cards' }).press('Enter');
  await expect(button(page, 'Details for Stone facade')).toBeFocused();
  const email = crypto.randomUUID() + '@example.test';
  const viewer = await newUserContext(browser, 'Viewer', email);
  try {
    const added = await page.request.post('/api/projects/' + projectId + '/members', { data: { email, role: 'viewer' } });
    expect(added.ok()).toBe(true);
    const member = viewer.page;
    await member.goto('/p/' + projectId + '/d/' + docId);
    await expect(member.locator('.pm-script:visible')).toBeVisible();
    await command(member, 'Open Mood Boards');
    await button(member, 'Viewer references').press('Enter');
    await expect(button(member, 'Add images')).toHaveCount(0);
    await button(member, 'Export or share').press('Enter');
    const share = dialog(member, 'Export or share mood board');
    await share.getByLabel('Private reference', { exact: true }).uncheck();
    await share.getByRole('button', { name: 'Preview selection' }).press('Enter');
    const preview = share.getByRole('region', { name: 'Release preview' });
    const image = preview.getByRole('img', { name: 'Blue stone facade' });
    await expect(image).toBeVisible();
    await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    const credit = preview.getByText('Location team', { exact: true });
    await credit.scrollIntoViewIfNeeded();
    await expect(credit).toBeInViewport();
    await expect(image).toBeInViewport();
    await expect(preview).not.toContainText('Private reference');
    await expect(share.getByRole('button', { name: /Publish|Manage links/ })).toHaveCount(0);
    await shot(member, info, 'viewer-preview');
    const csv = (await download(member, share, 'CSV', info.outputPath('viewer.csv'))).toString();
    expect(csv).toContain('Keep the facade');
    expect(csv).not.toContain('Private reference');
    const pdf = await download(member, share, 'PDF', info.outputPath('viewer.pdf'));
    expect(execFileSync('pdftotext', ['-', '-'], { input: pdf }).toString()).toContain('Location team');
    await member.keyboard.press('Escape');
    await expect(button(member, 'Export or share')).toBeFocused();
  } finally {
    await viewer.ctx.close();
  }
});

test('touch card actions stay on screen with several section destinations', async ({ browser }, info) => {
  const phone = await browser.newContext({ viewport: { width: 850, height: 844 }, hasTouch: true, isMobile: true });
  try {
    const page = await phone.newPage();
    await shotProject(page);
    await createBoard(page, 'Touch reference wall');
    await page.setViewportSize({ width: 390, height: 844 });
    await upload(page, await png('Late night location reference', 'brown'));
    await button(page, 'Add section').tap();
    const section = dialog(page, 'Add section');
    for (const [index, name] of [
      'Very long destination section for late night location references', 'Lighting', 'Exteriors', 'Costumes',
    ].entries()) {
      if (index > 0) await button(page, 'Add section').tap();
      await section.getByLabel('Section title').fill(name);
      await section.getByRole('button', { name: 'Add section' }).tap();
      await expect(section).toHaveCount(0);
    }
    const actions = button(page, 'Actions for Late night location reference');
    const box = (await actions.boundingBox())!;
    // Tap towards the right edge of the trigger so the real pointer position anchors the menu.
    await actions.tap({ position: { x: box.width - 5, y: box.height / 2 } });
    const menu = page.getByRole('menu', { name: 'Card actions' });
    await expect(menu).toBeVisible();
    await shot(page, info, 'touch-actions');
    const menuBox = (await menu.boundingBox())!;
    expect.soft(menuBox.x + menuBox.width).toBeLessThanOrEqual(390);
    expect(menuBox.y + menuBox.height).toBeLessThanOrEqual(844);
  } finally {
    await phone.close();
  }
});

const ACTS = [
  '# ACT ONE', '', 'INT. KITCHEN - DAY', '= Kitchen synopsis', '', 'A private action.', '',
  '# ACT TWO', '', 'EXT. ROOF - NIGHT', '= Roof synopsis', '', 'Wind howls.',
].join('\n');

async function checkNeighboringFeatures(page: Page, info: TestInfo, size: string) {
  await shotProject(page, ACTS);
  const script = page.locator('.pm-script:visible');
  await page.locator('.active-leaf').getByRole('button', { name: 'Split right', exact: true }).press('Enter');
  await expect(script).toHaveCount(2);
  await createBoard(page, 'Split reference wall');
  const moodLeaf = page.locator('.leaf').filter({ has: page.getByRole('heading', { name: 'Split reference wall' }) });
  const scriptLeaf = page.locator('.leaf').first();
  await expect(workspace(page)).toBeVisible();
  await expect(script).toHaveCount(1);
  await upload(page, await png('Reference still', 'steelblue'));
  await expect(workspace(page).locator('.mb-preview img[src^="/api/"]')).toHaveCount(1);
  if (size === 'phone') await page.setViewportSize({ width: 390, height: 844 });
  if (size === 'zoom') await zoomTo200(page);

  for (const theme of ['light', 'dark']) {
    if (await page.locator('html').getAttribute('data-theme') !== theme) await command(page, 'Toggle light/dark theme');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await button(page, 'Details for Reference still').press('Enter');
    await caption(page).fill('Split pane caption, ' + theme);
    await inspector(page).getByRole('button', { name: 'Back to cards' }).press('Enter');
    await expect(button(page, 'Details for Reference still')).toBeFocused();
    await shot(page, info, size + '-board-' + theme);
    await scan(page, '.mb-workspace');

    const toggle = scriptLeaf.getByRole('button', { name: 'Synopses', exact: true });
    if (await toggle.getAttribute('aria-pressed') === 'false') await toggle.press('Enter');
    await expect(scriptLeaf.locator('.el-synopsis').first()).toBeVisible();
    await toggle.press('Enter');
    await expect(scriptLeaf.locator('.el-synopsis').first()).toBeHidden();
    await toggle.press('Enter');
    await expect(scriptLeaf.locator('.el-synopsis').first()).toBeVisible();

    const title = scriptLeaf.getByRole('button', { name: 'Title page', exact: true });
    await title.press('Enter');
    const titlePage = dialog(page, 'Title page');
    await titlePage.getByRole('textbox', { name: 'Title', exact: true }).fill('SPLIT REFERENCE');
    const enlarge = titlePage.getByRole('button', { name: 'Enlarge', exact: true });
    await enlarge.press('Enter');
    const enlarged = dialog(page, 'Enlarged preview');
    await expect(enlarged).toContainText('SPLIT REFERENCE');
    await expect(enlarged).toHaveCSS('opacity', '1');
    await shot(page, info, size + '-title-' + theme);
    await page.keyboard.press('Escape');
    await expect(enlarged).toHaveCount(0);
    await expect(enlarge).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(titlePage).toHaveCount(0);

    if (size !== 'desktop') {
      const action = scriptLeaf.locator('.el-action').first();
      await action.click();
      await page.keyboard.press('End');
      await page.evaluate(() => {
        const vv = window.visualViewport!;
        Object.defineProperty(vv, 'height', { configurable: true, value: Math.max(150, Math.min(420, innerHeight - 145)) });
        vv.dispatchEvent(new Event('resize'));
      });
      await expect(page.locator('html')).toHaveClass(/\bkb-open\b/);
      await expect(scriptLeaf.getByRole('group', { name: 'Quick line type' })).toBeVisible();
      await page.keyboard.insertText('!');
      await expect(action).toContainText('!');
      await page.keyboard.press('Backspace');
      await expect(action).toHaveText('A private action.');
      await shot(page, info, size + '-writing-' + theme);
      await scriptLeaf.getByRole('button', { name: 'Hide keyboard' }).press('Enter');
      await page.evaluate(() => {
        Reflect.deleteProperty(window.visualViewport!, 'height');
        window.visualViewport!.dispatchEvent(new Event('resize'));
      });
      await expect(page.locator('html')).not.toHaveClass(/\bkb-open\b/);
    }

    await scriptLeaf.getByRole('tab', { name: 'Coverage', exact: true }).press('Enter');
    await page.getByRole('button', { name: 'Index cards', exact: true }).press('Enter');
    const cards = page.locator('.cards-grid:visible');
    const moveTo = cards.locator('.index-card[aria-label*="KITCHEN"] select.card-move');
    await moveTo.selectOption({ label: 'End of ACT TWO' });
    const kitchenAndActs = cards.locator('.act-row, .index-card[aria-label*="KITCHEN"]');
    await expect(kitchenAndActs).toHaveText([/ACT ONE/, /ACT TWO/, /INT. KITCHEN/]);
    await shot(page, info, size + '-acts-' + theme);
    await page.getByRole('button', { name: 'Undo card change' }).press('Enter');
    await expect(kitchenAndActs).toHaveText([/ACT ONE/, /INT. KITCHEN/, /ACT TWO/]);
    await page.locator('.leaf').filter({ has: cards }).getByRole('tab', { name: 'Coverage', exact: true }).press('Enter');
    await expect(moodLeaf.locator('.mb-card')).toContainText('Split pane caption, ' + theme);
    await expect(scriptLeaf.locator('.el-synopsis').first()).toBeVisible();
  }
}

for (const size of ['desktop', 'phone']) {
  test('Mood Boards and screenplay tools coexist in split panes at ' + size + ' width', async ({ page }, info) => {
    test.setTimeout(90_000);
    await checkNeighboringFeatures(page, info, size);
  });
}

async function zoomTo200(page: Page) {
  const dpr = await page.evaluate(() => devicePixelRatio);
  const settings = await page.context().newPage();
  try {
    await settings.goto('chrome://settings/appearance');
    await settings.getByRole('combobox', { name: 'Page zoom', exact: true }).selectOption({ label: '200%' });
  } finally {
    await settings.close();
  }
  await page.bringToFront();
  await expect.poll(() => page.evaluate(() => devicePixelRatio)).toBe(dpr * 2);
}

test('Mood Boards and screenplay tools coexist in split panes at native 200% zoom', async ({}, info) => {
  test.setTimeout(90_000);
  const profile = mkdtempSync(join(info.project.outputDir, 'native-coexistence-'));
  try {
    const context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium', viewport: null, args: ['--window-size=1400,900'],
      baseURL: info.project.use.baseURL, serviceWorkers: 'block',
    });
    try {
      await checkNeighboringFeatures(context.pages()[0], info, 'zoom');
    } finally {
      await context.close();
    }
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
});

test('ArrowRight advances the lightbox while its Close button has keyboard focus', async ({ page }, info) => {
  await shotProject(page);
  await createBoard(page, 'Lightbox keys');
  await upload(page, await png('First still', 'coral'), await png('Second still', 'navy'));
  await expect(workspace(page).locator('.mb-preview img[src^="/api/"]')).toHaveCount(2);
  const opener = button(page, 'Preview First still');
  await opener.press('Enter');
  const lightbox = dialog(page, 'First still');
  await expect(lightbox.getByRole('button', { name: 'Previous image' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(lightbox.getByRole('button', { name: 'Close', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await shot(page, info, 'lightbox-close-focus');
  await expect(dialog(page, 'Second still')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(opener).toBeFocused();
});
