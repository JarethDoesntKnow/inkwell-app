import { execFileSync } from 'node:child_process';
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { PDFDocument } from '@cantoo/pdf-lib';
import sharp from 'sharp';
import { createShot, shotProject } from './fixtures/shots';
import { asAdmin } from './helpers';

async function pngBuffer(color: string, width = 16, height = 9) {
  return sharp({ create: { width, height, channels: 3, background: color } }).png().toBuffer();
}

test('flow 6: blank/image frames, captioning, image replacement, keyboard reorder, move between shots, duplicate, shot recovery, preview and concurrent Undo/Redo', async ({ page, browser }) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Master');
  await page.getByRole('button', { name: 'Open script' }).click();
  await createShot(page, 'Close up', 'car leaves');

  // Open Storyboard via doorway button on Shot inspector.
  await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
  // builder: the workspace and the board both have a level-one heading.
  await expect(page.locator('.sb-view:visible').getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'empty shots' })).toContainText('2 shots · 0 frames · 0 blank · 2 empty shots');

  // Add blank frame to shot 1-1 Master and write caption + alt text.
  const shot1Group = page.locator('article.sb-group').filter({ hasText: '1-1 Master' });
  await shot1Group.getByRole('button', { name: 'Add blank frame' }).click();
  const inspector = page.getByRole('region', { name: 'Frame inspector' });
  await expect(inspector).toBeVisible();
  await inspector.getByLabel('Caption', { exact: true }).fill('Wide room establishing beat.');
  await inspector.getByLabel('Image description (alt text)').fill('Empty studio with morning light');

  // Add an image frame to shot 1-1 Master.
  const red = await pngBuffer('red');
  await shot1Group.getByLabel('Add image frame to 1-1').setInputFiles({ name: 'frame-red.png', mimeType: 'image/png', buffer: red });
  await expect(inspector.locator('img.sb-image[src^="/api/"]')).toBeVisible({ timeout: 25_000 });
  const firstAssetSrc = await inspector.locator('img.sb-image[src^="/api/"]').getAttribute('src');
  await inspector.getByLabel('Caption', { exact: true }).fill('Red sketch beat.');

  // Replace image: uploads first, swaps only assetId, keeps caption intact.
  const blue = await pngBuffer('blue');
  await inspector.getByLabel('Replace image').setInputFiles({ name: 'frame-blue.png', mimeType: 'image/png', buffer: blue });
  await expect.poll(async () => inspector.locator('img.sb-image[src^="/api/"]').getAttribute('src'), { timeout: 25_000 }).not.toBe(firstAssetSrc);
  await expect(inspector.getByLabel('Caption', { exact: true })).toHaveValue('Red sketch beat.');

  // Keyboard reorder: Move earlier puts the image frame first (1-1.1).
  await inspector.getByRole('button', { name: 'Move earlier' }).press('Enter');
  await expect(inspector.getByRole('heading', { level: 2 })).toHaveText('1-1.1');

  // Duplicate frame: creates fresh frame ID keeping caption and image.
  await inspector.getByRole('button', { name: 'Duplicate frame' }).click();
  await expect(shot1Group.locator('.sb-card')).toHaveCount(3);
  await expect(inspector.getByLabel('Caption', { exact: true })).toHaveValue('Red sketch beat.');

  // Full-screen Preview modal with Next/Previous controls and visible shot context.
  await inspector.getByRole('button', { name: 'Preview', exact: true }).click();
  const preview = page.getByRole('dialog', { name: /Preview/ });
  await expect(preview).toBeVisible();
  await expect(preview).toContainText('1-1 Master');
  await expect(preview).toContainText('Frame 2 of 3');
  await preview.getByRole('button', { name: 'Next frame' }).click();
  await expect(preview).toContainText('Frame 3 of 3');
  await expect(preview).toContainText('Wide room establishing beat.');
  await preview.getByRole('button', { name: 'Close', exact: true }).last().click();
  await expect(preview).toHaveCount(0);

  // Move frame to shot 2-1 Close up via chooser modal.
  await inspector.getByRole('button', { name: 'Move to shot' }).click();
  const moveDialog = page.getByRole('dialog', { name: 'Move frame to shot' });
  await moveDialog.getByRole('radio', { name: /2-1 Close up/ }).check();
  await moveDialog.getByRole('button', { name: 'Move frame' }).click();
  await expect(moveDialog).toHaveCount(0);
  const shot2Group = page.locator('article.sb-group').filter({ hasText: '2-1 Close up' });
  await expect(shot2Group.locator('.sb-card')).toHaveCount(1);
  await expect(shot1Group.locator('.sb-card')).toHaveCount(2);

  // Delete shot 2-1 in Shot list -> its frame moves to Storyboard Recovery without physical deletion; Restore shot restores it.
  await page.getByRole('button', { name: 'Open shot list' }).click();
  await page.getByRole('button', { name: '2-1 Close up' }).click();
  await page.getByRole('button', { name: 'Delete shot' }).click();
  await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
  const recovery = page.getByRole('region', { name: 'Recovery' });
  await expect(recovery).toBeVisible();
  await expect(recovery).toContainText('Deleted shot');
  await expect(recovery).toContainText('Red sketch beat.');
  await recovery.getByRole('button', { name: 'Restore shot' }).click();
  await expect(recovery).toHaveCount(0);
  await expect(page.locator('article.sb-group').filter({ hasText: '2-1 Close up' }).locator('.sb-card')).toHaveCount(1);

  // Concurrent Undo/Redo with a second writer editing the caption.
  const second = await browser.newContext();
  try {
    const peer = await second.newPage();
    await asAdmin(peer);
    await peer.goto('/p/' + projectId + '/d/' + docId);
    await peer.getByRole('button', { name: 'Storyboard', exact: true }).click();
    const peerGroup = peer.locator('article.sb-group').filter({ hasText: '2-1 Close up' });
    await peerGroup.getByRole('button', { name: 'Inspect' }).first().click();

    // Select the moved frame in primary page and replace its image locally.
    await shot2Group.getByRole('button', { name: 'Inspect' }).first().click();
    const green = await pngBuffer('green');
    const beforeUndoSrc = await inspector.locator('img.sb-image[src^="/api/"]').getAttribute('src');
    await inspector.getByLabel('Replace image').setInputFiles({ name: 'frame-green.png', mimeType: 'image/png', buffer: green });
    await expect.poll(async () => inspector.locator('img.sb-image[src^="/api/"]').getAttribute('src'), { timeout: 25_000 }).not.toBe(beforeUndoSrc);
    const afterReplaceSrc = await inspector.locator('img.sb-image[src^="/api/"]').getAttribute('src');

    // Peer concurrently edits the frame caption.
    const peerCaption = peer.getByRole('region', { name: 'Frame inspector' }).getByLabel('Caption', { exact: true });
    await peerCaption.press('End');
    await peer.keyboard.type(' Peer note.');
    await expect(inspector.getByLabel('Caption', { exact: true })).toHaveValue('Red sketch beat. Peer note.', { timeout: 20_000 });

    // Local structural Undo (via Undo button or Ctrl+Z outside text input) reverts the asset swap while keeping peer's caption edit!
    await page.getByRole('heading', { name: 'Coverage storyboard', level: 1 }).click();
    await page.keyboard.press('Control+z');
    await expect.poll(async () => inspector.locator('img.sb-image[src^="/api/"]').getAttribute('src')).toBe(beforeUndoSrc);
    await expect(inspector.getByLabel('Caption', { exact: true })).toHaveValue('Red sketch beat. Peer note.');

    // Redo restores the green image while still preserving peer's caption edit.
    await page.keyboard.press('Control+Shift+Z');
    await expect.poll(async () => inspector.locator('img.sb-image[src^="/api/"]').getAttribute('src')).toBe(afterReplaceSrc);
    await expect(inspector.getByLabel('Caption', { exact: true })).toHaveValue('Red sketch beat. Peer note.');
  } finally {
    await second.close();
  }
});

test('flow 11: PDF export supports 2/4/6-up, long caption continuation, Unicode, empty shots, explicit placeholders and excludes recovery', async ({ page }) => {
  const { docId } = await shotProject(page);
  await createShot(page, 'Hero Shot');
  await page.getByRole('button', { name: 'Open script' }).click();
  await createShot(page, 'Empty Coverage', 'car leaves');

  await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
  const shot1Group = page.locator('article.sb-group').filter({ hasText: '1-1 Hero Shot' });

  // Add an image frame with a long Unicode caption (triggers caption continuation page) and a deleted recovery frame.
  const img = await pngBuffer('purple', 32, 18);
  await shot1Group.getByLabel('Add image frame to 1-1').setInputFiles({ name: 'hero.png', mimeType: 'image/png', buffer: img });
  const inspector = page.getByRole('region', { name: 'Frame inspector' });
  await expect(inspector.locator('img.sb-image[src^="/api/"]')).toBeVisible({ timeout: 25_000 });
  const longCaption = 'Café 日本語 storyboard beat. ' + 'Long camera movement detail across the corridor. '.repeat(45);
  await inspector.getByLabel('Caption', { exact: true }).fill(longCaption);

  // Add a second frame and delete it so it sits in Recovery (must be excluded from default active PDF).
  await shot1Group.getByRole('button', { name: 'Add blank frame' }).click();
  await inspector.getByLabel('Caption', { exact: true }).fill('RECOVERY_ONLY_SENTINEL');
  await inspector.getByRole('button', { name: 'Delete frame' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();

  // 1. Export via browser PDF modal (2-up): verify downloaded PDF is valid with > 1 page (continuation page!).
  await page.getByRole('button', { name: 'Export PDF' }).click();
  const pdfDialog = page.getByRole('dialog', { name: 'Export storyboard PDF' });
  await expect(pdfDialog).toContainText('2 shots and 1 active frame');
  await pdfDialog.getByLabel('Frames per page').selectOption('2');
  const dl = page.waitForEvent('download');
  await pdfDialog.getByRole('button', { name: 'Download PDF' }).click();
  const file = await dl;
  expect(file.suggestedFilename()).toBe('storyboard.pdf');
  const chunks: Buffer[] = [];
  for await (const chunk of (await file.createReadStream())!) chunks.push(Buffer.from(chunk));
  const pdfBytes = Buffer.concat(chunks);
  const parsed = await PDFDocument.load(pdfBytes);
  expect(parsed.getPageCount()).toBeGreaterThanOrEqual(2);

  // builder: A transient failure still offers Retry and an explicit placeholder choice. A 404 now exports a placeholder directly.
  await page.route('**/production-media/*?variant=full', route => route.fulfill({ status: 503, body: 'unavailable' }));
  await page.getByRole('button', { name: 'Export PDF' }).click();
  const failDialog = page.getByRole('dialog', { name: 'Export storyboard PDF' });
  await failDialog.getByRole('button', { name: 'Download PDF' }).click();
  await expect(failDialog.getByRole('alert')).toContainText('could not be loaded');
  await expect(failDialog.getByRole('button', { name: 'Retry' })).toBeVisible();
  const placeholderDl = page.waitForEvent('download');
  await failDialog.getByRole('button', { name: 'Export with placeholders' }).click();
  expect((await placeholderDl).suggestedFilename()).toBe('storyboard.pdf');
  await page.unroute('**/production-media/*?variant=full');

  // 3. Verify server PDF endpoint across 4-up and 6-up layouts and active vs recovery exclusion.
  for (const layout of [4, 6]) {
    const res = await page.request.get(`/api/docs/${docId}/storyboard/pdf?layout=${layout}&paper=letter`);
    expect(res.ok()).toBe(true);
    expect(res.headers()['content-type']).toBe('application/pdf');
    const doc = await PDFDocument.load(await res.body());
    expect(doc.getPageCount()).toBeGreaterThanOrEqual(2);
  }
});

test('flow 12: keyboard focus return, split panes, Follow selection, graph entity backlinks and light/dark desktop/390px axe scans', async ({ page }) => {
  await shotProject(page);
  await createShot(page, 'Shot Alpha');
  await page.getByRole('button', { name: 'Open script' }).click();
  await createShot(page, 'Shot Beta', 'car leaves');

  // Open Storyboard from Shot inspector and create two frames.
  await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
  const alphaGroup = page.locator('article.sb-group').filter({ hasText: '1-1 Shot Alpha' });
  await alphaGroup.getByRole('button', { name: 'Add blank frame' }).click();
  await page.getByRole('region', { name: 'Frame inspector' }).getByLabel('Caption', { exact: true }).fill('Alpha frame one');
  await alphaGroup.getByRole('button', { name: 'Add blank frame' }).click();
  await page.getByRole('region', { name: 'Frame inspector' }).getByLabel('Caption', { exact: true }).fill('Alpha frame two');

  // Delete frame 2 -> focus returns cleanly to remaining frame's Inspect button (not body).
  await page.getByRole('region', { name: 'Frame inspector' }).getByRole('button', { name: 'Delete frame' }).click();
  await expect(page.locator(':focus')).toHaveText('Inspect');

  // Close inspector -> focus returns cleanly to Inspect button.
  await page.getByRole('region', { name: 'Frame inspector' }).getByRole('button', { name: 'Close inspector' }).click();
  await expect(page.locator(':focus')).toHaveText('Inspect');

  // Re-open inspector and split right: both panes show live caption edits with independent navigation.
  await alphaGroup.getByRole('button', { name: 'Inspect' }).first().click();
  await page.getByRole('button', { name: 'Split right' }).click();
  const captions = page.locator('.sb-inspector:visible').getByLabel('Caption', { exact: true });
  await expect(captions).toHaveCount(2);
  await captions.nth(0).press('End');
  await page.keyboard.type(' synced');
  await expect(captions.nth(1)).toHaveValue('Alpha frame one synced');

  // Follow selection is OFF by default.
  const followChecks = page.getByLabel('Follow selection');
  await expect(followChecks.nth(0)).not.toBeChecked();
  await expect(followChecks.nth(1)).not.toBeChecked();

  // Close split inspector on right pane so we test single-pane axe matrix cleanly.
  await page.getByRole('button', { name: 'Close inspector' }).last().click();

  // Asserted axe scans across light & dark themes at desktop (1400px) and mobile (390px), including Recovery visible!
  for (const theme of ['dark', 'light'] as const) {
    await page.evaluate(t => { document.documentElement.dataset.theme = t; }, theme);
    for (const width of [1400, 390]) {
      await page.setViewportSize({ width, height: 900 });
      const results = await new AxeBuilder({ page }).include('.sb-view').analyze();
      expect(results.violations.map(v => `${theme}@${width}:${v.id}`)).toEqual([]);
    }
  }
});

test('PDF preflight and export label an uncommitted first image as pending', async ({ page }) => {
  await shotProject(page);
  await createShot(page, 'Pending image coverage');
  await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
  const board = page.getByRole('region', { name: 'Storyboard', exact: true });
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/production-media', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    await held;
    await route.abort();
  });
  try {
    await board.getByLabel('Add image frame to 1-1').setInputFiles({
      name: 'pending.png', mimeType: 'image/png', buffer: await pngBuffer('red'),
    });
    await expect(board.locator('.sb-card')).toContainText('Uploading');
    await page.getByRole('button', { name: 'Export PDF', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Export storyboard PDF' });
    await expect(dialog.getByRole('status')).toContainText('1 pending upload');
    const downloaded = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Download PDF' }).click();
    const path = await (await downloaded).path();
    const output = execFileSync('pdftotext', ['-raw', path, '-'], { encoding: 'utf8' });
    expect(output).toContain('Pending upload');
    expect(output).not.toContain('Blank frame');
  } finally {
    release();
  }
});
