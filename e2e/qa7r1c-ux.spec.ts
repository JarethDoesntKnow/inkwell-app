import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { chromium, expect, test, type Page, type TestInfo } from '@playwright/test';
import sharp from 'sharp';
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
  await page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled' });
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
    await page.reload();
    await expect(workspace(page).getByText('Upload pending', { exact: true })).toHaveCount(2);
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
      const dpr = await page.evaluate(() => devicePixelRatio);
      const settings = await context.newPage();
      await settings.goto('chrome://settings/appearance');
      await settings.getByRole('combobox', { name: 'Page zoom', exact: true }).selectOption({ label: '200%' });
      await settings.close();
      await page.bringToFront();
      await expect.poll(() => page.evaluate(() => devicePixelRatio)).toBe(dpr * 2);
      for (const theme of ['light', 'dark']) {
        if (await page.locator('html').getAttribute('data-theme') !== theme) await command(page, 'Toggle light/dark theme');
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await caption(page).fill('Both panes, ' + theme);
        await expect(page.locator('.mb-inspector').first().getByRole('textbox', { name: /caption/ })).toHaveValue('Both panes, ' + theme);
        const cdp = await context.newCDPSession(page);
        const { data } = await cdp.send('Page.captureScreenshot', { captureBeyondViewport: false });
        await cdp.detach();
        const path = info.outputPath('zoom-' + theme + '.png');
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, Buffer.from(data, 'base64'));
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
    await context.setOffline(true);
    await expect(page.getByText('Offline: saved on this device', { exact: true })).toBeVisible();
    await context.setOffline(false);
    await expect(page.getByText('Saved & synced', { exact: true })).toBeVisible();
    expect((await page.request.get(imageUrl)).ok()).toBe(true);
    await shot(page, info, 'thumbnail-after-reconnect');
    await expect(imageCard.locator('img')).toBeVisible();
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
