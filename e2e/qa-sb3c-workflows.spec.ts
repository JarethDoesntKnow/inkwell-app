import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { PDFDocument } from '@cantoo/pdf-lib';
import sharp from 'sharp';
import { createShot, shotProject } from './fixtures/shots';

test.use({ serviceWorkers: 'block' });

async function choose(page: Page, command: string) {
  await page.keyboard.press('Control+p');
  const query = page.getByRole('dialog', { name: 'Command palette' }).getByRole('combobox');
  await expect(query).toBeFocused();
  await page.keyboard.type(command);
  await expect(page.getByRole('option', { name: new RegExp(command, 'i') }).first()).toBeVisible();
  await page.keyboard.press('Enter');
}

async function makeImage(name: string, background: string, format: 'png' | 'webp' = 'png', width = 96, height = 54) {
  const s = sharp({ create: { width, height, channels: 3, background } });
  const buffer = format === 'webp' ? await s.webp().toBuffer() : await s.png().toBuffer();
  return { name, mimeType: format === 'webp' ? 'image/webp' : 'image/png', buffer };
}

test('Director end-to-end keyboard workflow, SB6 flags, and Recovery Restore-shot focus in split pane', async ({ page }, info) => {
  test.setTimeout(120_000);
  await shotProject(page);
  await createShot(page, 'Hero Wide');
  await page.getByRole('button', { name: 'Open script' }).click();
  await createShot(page, 'Reverse Close', 'car leaves');

  // Open Storyboard via Command Palette (keyboard-first).
  await choose(page, 'Open storyboard');
  const board = page.locator('.leaf .sb-view:visible');
  const group1 = board.locator('article.sb-group').filter({ hasText: '1-1 Hero Wide' });
  const group2 = board.locator('article.sb-group').filter({ hasText: '2-1 Reverse Close' });
  await expect(group1).toBeVisible();
  await expect(group2).toBeVisible();
  await expect(group1).toContainText('Empty shot — no frames yet');

  // Add blank frame via keyboard Enter, write distinct caption and alt text.
  await group1.getByRole('button', { name: 'Add blank frame' }).focus();
  await page.keyboard.press('Enter');
  const inspector = board.getByRole('region', { name: 'Frame inspector' });
  await expect(inspector).toBeVisible();
  await inspector.getByLabel('Caption', { exact: true }).fill('Establish hero in doorway');
  await inspector.getByLabel('Image description (alt text)').fill('Wide monochrome doorway sketch');

  // Add PNG and WebP image frames to 1-1.
  await group1.getByLabel('Add image frame to 1-1').setInputFiles(await makeImage('frame-a.png', 'crimson', 'png'));
  await expect(inspector.locator('img[src^="/api/"]')).toBeVisible({ timeout: 20_000 });
  const pngSrc = await inspector.locator('img[src^="/api/"]').getAttribute('src');
  await inspector.getByLabel('Caption', { exact: true }).fill('Camera dollies in');
  await inspector.getByLabel('Image description (alt text)').fill('Crimson wide storyboard');

  await group1.getByLabel('Add image frame to 1-1').setInputFiles(await makeImage('frame-b.webp', 'navy', 'webp'));
  await expect(inspector.locator('img[src^="/api/"]')).toBeVisible({ timeout: 20_000 });
  await inspector.getByLabel('Caption', { exact: true }).fill('Close on hands');
  await expect(group1.locator('.sb-card')).toHaveCount(3);

  // Keyboard reorder: Move earlier announces position in polite live region and updates order.
  const moveEarlier = inspector.getByRole('button', { name: 'Move earlier' });
  await moveEarlier.focus();
  await page.keyboard.press('Enter');
  await expect(board.locator('[aria-live="polite"]')).toContainText('position 2');
  await expect(group1.locator('.sb-card').nth(1)).toContainText('Close on hands');

  // Duplicate frame copies caption and creates a 4th card.
  await inspector.getByRole('button', { name: 'Duplicate frame' }).press('Enter');
  await expect(group1.locator('.sb-card')).toHaveCount(4);
  await expect(inspector.getByLabel('Caption', { exact: true })).toHaveValue('Close on hands');

  // Move duplicated frame to 2-1 via keyboard Move to shot dialog.
  await inspector.getByRole('button', { name: 'Move to shot' }).press('Enter');
  const moveDialog = page.getByRole('dialog', { name: 'Move frame to shot' });
  await expect(moveDialog).toBeVisible();
  await moveDialog.getByRole('radio', { name: /2-1 Reverse Close/ }).check();
  await moveDialog.getByRole('button', { name: 'Move frame' }).press('Enter');
  await expect(moveDialog).toHaveCount(0);
  await expect(group1.locator('.sb-card')).toHaveCount(3);
  await expect(group2.locator('.sb-card')).toHaveCount(1);

  // Replace image on frame-a (now 3rd in 1-1) -> keeps caption; Undo restores prior PNG asset!
  await group1.locator('.sb-card').filter({ hasText: 'Camera dollies in' }).getByRole('button', { name: 'Inspect' }).press('Enter');
  await expect(inspector.locator('img[src^="/api/"]')).toHaveAttribute('src', pngSrc!);
  await inspector.getByLabel('Replace image').setInputFiles(await makeImage('frame-a-v2.png', 'teal', 'png'));
  await expect(inspector.locator('img[src^="/api/"]')).not.toHaveAttribute('src', pngSrc!, { timeout: 20_000 });
  await expect(inspector.getByLabel('Caption', { exact: true })).toHaveValue('Camera dollies in');
  // Focus outside input and Undo -> restores prior asset while preserving caption.
  await inspector.getByRole('button', { name: 'Preview', exact: true }).focus();
  await page.keyboard.press('Control+z');
  await expect(inspector.locator('img[src^="/api/"]')).toHaveAttribute('src', pngSrc!);
  await expect(inspector.getByLabel('Caption', { exact: true })).toHaveValue('Camera dollies in');

  // Preview modal keyboard navigation (ArrowLeft / ArrowRight) and shot context.
  await inspector.getByRole('button', { name: 'Preview', exact: true }).press('Enter');
  const preview = page.getByRole('dialog', { name: /Preview/ });
  await expect(preview).toContainText('1-1 Hero Wide');
  await expect(preview).toContainText('Frame 3 of 4');
  await page.keyboard.press('ArrowRight');
  await expect(preview).toContainText('2-1 Reverse Close');
  await expect(preview).toContainText('Frame 4 of 4');
  await page.keyboard.press('ArrowLeft');
  await expect(preview).toContainText('Frame 3 of 4');
  await page.keyboard.press('Escape');
  await expect(preview).toHaveCount(0);

  // Split pane with Script on left and Storyboard on right for SB6 + Restore-shot focus check!
  await page.getByRole('button', { name: 'Split right' }).click();
  await page.locator('.leaf').first().getByRole('tab', { name: 'Coverage', exact: true }).click();
  await expect(page.locator('.leaf').first().locator('.pm-script')).toBeVisible();
  await page.locator('.leaf').last().getByRole('tab', { name: /Storyboard/ }).click();

  // SB6: Edit script line -> Needs review flag appears without altering captions or alt text.
  const line = page.locator('.leaf').first().locator('.pm-script .el').filter({ hasText: 'private action' });
  await line.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' revised for director');
  const rightBoard = page.locator('.leaf').last().locator('.sb-view:visible');
  const rightGroup1 = rightBoard.locator('article.sb-group').filter({ hasText: '1-1 Hero Wide' });
  await expect(rightGroup1.locator('.sb-badge')).toContainText('Needs review');
  await expect(rightGroup1).toContainText('Camera dollies in');
  const needsReview = rightBoard.getByLabel('Needs review', { exact: true });
  await needsReview.check();
  await expect(rightBoard.locator('.sb-group')).toHaveCount(1);
  await expect(rightGroup1).toBeVisible();
  await needsReview.uncheck();
  await page.screenshot({ path: info.outputPath('director-sb6-flagged.png') });

  // Review in shot inspector clears flag without modifying frame caption or alt text.
  await rightGroup1.getByRole('button', { name: 'Review in shot inspector' }).click();
  const shotInspector = page.locator('.leaf').last().getByRole('region', { name: 'Shot inspector' });
  await expect(shotInspector).toBeVisible();
  await shotInspector.getByRole('button', { name: /Mark reviewed/i }).click();
  await shotInspector.getByRole('button', { name: 'Storyboard', exact: true }).click();
  await expect(rightGroup1.locator('.sb-badge')).toHaveCount(0);
  await rightGroup1.locator('.sb-card').filter({ hasText: 'Camera dollies in' }).getByRole('button', { name: 'Inspect' }).click();
  const rightInspector = rightBoard.getByRole('region', { name: 'Frame inspector' });
  await expect(rightInspector.getByLabel('Caption', { exact: true })).toHaveValue('Camera dollies in');
  await expect(rightInspector.getByLabel('Image description (alt text)')).toHaveValue('Crimson wide storyboard');

  // Delete shot 1-1 in Shot list -> frames move to Recovery -> Restore shot via keyboard keeps focus inside Storyboard (NEVER in split Script!).
  await rightBoard.getByRole('button', { name: 'Open shot list' }).click();
  await page.locator('.leaf').last().getByRole('button', { name: /Hero Wide/ }).click();
  await page.locator('.leaf').last().getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Delete shot' }).click();
  await page.locator('.leaf').last().getByRole('tab', { name: /Storyboard/ }).click();
  const recovery = rightBoard.getByRole('region', { name: 'Recovery' });
  await expect(recovery).toContainText('Deleted shot');
  await recovery.getByRole('button', { name: 'Restore shot' }).first().focus();
  await page.keyboard.press('Enter');
  await expect(recovery).toHaveCount(0);
  await expect(rightGroup1).toBeVisible();
  const restoreFocus = await page.evaluate(() => ({
    inBoard: !!document.activeElement?.closest('.sb-view'),
    inScript: !!document.activeElement?.closest('.pm-script'),
    body: document.activeElement === document.body,
  }));
  expect(restoreFocus, 'Focus after Restore shot from Recovery').toEqual({ inBoard: true, inScript: false, body: false });
});

test('1st AD workflow: Shot list split + Follow selection, SB5/SB9 counts & PDF retry/placeholders, share agreement, themes & axe', async ({ page, browser }, info) => {
  test.setTimeout(120_000);
  await shotProject(page);
  await createShot(page, 'Master Coverage');
  await page.getByRole('button', { name: 'Open script' }).click();
  await createShot(page, 'Empty Insert', 'car leaves');

  // Split right: Shot list on left, Storyboard on right.
  await page.getByRole('button', { name: 'Split right' }).click();
  await page.locator('.leaf').last().getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
  const leftLeaf = page.locator('.leaf').first();
  const rightBoard = page.locator('.leaf').last().locator('.sb-view:visible');

  // Follow selection must be OFF by default and not steal selection.
  const follow = rightBoard.getByLabel('Follow selection', { exact: true });
  await expect(follow).not.toBeChecked();
  const group1 = rightBoard.locator('article.sb-group').filter({ hasText: '1-1 Master Coverage' });
  const group2 = rightBoard.locator('article.sb-group').filter({ hasText: '2-1 Empty Insert' });
  await group1.getByLabel('Add image frame to 1-1').setInputFiles(await makeImage('master.png', '#336699'));
  const rightInspector = rightBoard.getByRole('region', { name: 'Frame inspector' });
  await expect(rightInspector.locator('img[src^="/api/"]')).toBeVisible({ timeout: 20_000 });
  await rightInspector.getByLabel('Caption', { exact: true }).fill('Master frame caption');
  await group1.getByRole('button', { name: 'Add blank frame' }).click();
  await rightInspector.getByLabel('Caption', { exact: true }).fill('Blank placeholder beat');
  // Add a 3rd frame and delete it into Recovery.
  await group1.getByRole('button', { name: 'Add blank frame' }).click();
  await rightInspector.getByLabel('Caption', { exact: true }).fill('Deleted AD beat');
  await rightInspector.getByRole('button', { name: 'Delete frame' }).click();

  // Clicking shot 2-1 in Shot list while Follow selection is OFF must NOT steal Storyboard's active group.
  await expect(group1).toHaveClass(/sb-group-active/);
  await leftLeaf.getByRole('button', { name: /Empty Insert/ }).click();
  await expect(group1).toHaveClass(/sb-group-active/);

  // Enable Follow selection -> clicking shot 1-1 then 2-1 in Shot list tracks active group in Storyboard!
  await follow.check();
  await leftLeaf.getByRole('button', { name: /Master Coverage/ }).click();
  await expect(group1).toHaveClass(/sb-group-active/);
  await leftLeaf.getByRole('button', { name: /Empty Insert/ }).click();
  await expect(group2).toHaveClass(/sb-group-active/);

  // SB9 count agreement: in-app summary vs Export PDF modal (active + recovery toggle) vs logged-out Share!
  await expect(rightBoard.locator('.sb-summary')).toContainText('2 shots · 2 frames · 1 blank · 1 empty shot');
  await rightBoard.getByRole('button', { name: 'Export PDF' }).click();
  const pdfModal = page.getByRole('dialog', { name: 'Export storyboard PDF' });
  await expect(pdfModal).toContainText('Ready to export 2 shots and 2 active frames (1 empty shot included as labelled cells).');
  await pdfModal.getByLabel(/Include recovery items/).check();
  await expect(pdfModal).toContainText('Plus 1 recovery frame.');

  // builder: A transient 503 exercises the PDF Retry path. A missing image (404) now exports as a placeholder.
  let failOnce = true;
  await page.route('**/production-media/*?variant=full', route => {
    if (failOnce) { failOnce = false; return route.fulfill({ status: 503, body: 'unavailable' }); }
    return route.continue();
  });
  await pdfModal.getByLabel('Frames per page').selectOption('4');
  await pdfModal.getByLabel('Paper size').selectOption('Letter');
  await pdfModal.getByRole('button', { name: 'Download PDF' }).click();
  await expect(pdfModal.getByRole('alert')).toContainText('1 required frame image could not be loaded');
  const retryDl = page.waitForEvent('download');
  await pdfModal.getByRole('button', { name: 'Retry' }).click();
  const retriedFile = await retryDl;
  const chunks: Buffer[] = [];
  for await (const c of (await retriedFile.createReadStream())!) chunks.push(Buffer.from(c));
  const pdfDoc = await PDFDocument.load(Buffer.concat(chunks));
  expect(pdfDoc.getPageCount()).toBeGreaterThanOrEqual(1);
  await expect(pdfModal).toHaveCount(0);

  // Share link count agreement in logged-out context (must match active counts and exclude Recovery).
  await rightBoard.getByRole('button', { name: 'Manage share links' }).click();
  const shareDialog = page.getByRole('dialog', { name: /^Share:/ });
  await expect(shareDialog).toBeVisible();
  await shareDialog.getByRole('button', { name: 'Create view-only link' }).click();
  const linkInput = shareDialog.locator('input[readonly]').first();
  await expect(linkInput).toHaveValue(/\/share\//);
  const shareUrl = await linkInput.inputValue();
  await page.keyboard.press('Escape');

  const guest = await browser.newContext();
  try {
    const gPage = await guest.newPage();
    await gPage.goto(shareUrl);
    await expect(gPage.locator('.sb-shared')).toContainText('2 shots · 2 frames · 1 blank · 1 empty shot');
    await expect(gPage.locator('.sb-shared')).not.toContainText('Deleted AD beat');
    await expect(gPage.locator('.sb-shared')).toContainText('Empty shot — no frames');
    await expect(gPage.locator('.sb-shared')).toContainText('Blank frame');
    await gPage.screenshot({ path: info.outputPath('ad-shared-light.png') });
    const sharedAxe = await new AxeBuilder({ page: gPage }).analyze();
    expect(sharedAxe.violations.map(v => v.id), 'shared page light axe').toEqual([]);
  } finally {
    await guest.close();
  }

  // Light and dark themes at desktop (1400) and mobile (390) with asserted axe checks + screenshots.
  for (const theme of ['light', 'dark']) {
    if (await page.locator('html').getAttribute('data-theme') !== theme) await choose(page, 'Toggle light/dark theme');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    for (const width of [1400, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.screenshot({ path: info.outputPath(`ad-split-${theme}-${width}.png`) });
      const axe = await new AxeBuilder({ page }).analyze();
      expect.soft(axe.violations.map(v => v.id), `split/${theme}/${width}`).toEqual([]);
    }
  }
});

test('S21/S25/S28/S29: held Storyboard command/panel/share chunks block script input and all Storyboard modals satisfy ModalFrame', async ({ page }) => {
  test.setTimeout(90_000);
  const manifest = JSON.parse(readFileSync(resolve(process.env.WEB_DIST ?? 'apps/web/dist', '.vite/manifest.json'), 'utf8'));
  const panelFile = Object.values(manifest as Record<string, { file: string; src?: string }>)
    .find(e => e.src?.endsWith('modules/storyboard/Panel.tsx'))?.file;
  expect(panelFile, 'storyboard Panel chunk in manifest').toBeTruthy();

  await shotProject(page);
  await createShot(page, 'Guard Shot');
  await page.getByRole('button', { name: 'Open script' }).click();
  const scriptEl = page.locator('.pm-script:visible');
  const beforeText = await scriptEl.innerText();

  // S28: Hold Storyboard right-sidebar panel chunk while script is focused -> keystrokes must NOT leak to script!
  let releasePanel!: () => void;
  const panelHeld = new Promise<void>(r => { releasePanel = r; });
  let panelIntercepted = false;
  await page.route('**/' + panelFile, async route => {
    panelIntercepted = true;
    await panelHeld;
    await route.continue();
  });

  await scriptEl.locator('.el').filter({ hasText: 'private action' }).click();
  const rightTabs = page.getByRole('tablist', { name: 'Right sidebar views' });
  if (!(await rightTabs.isVisible())) await page.keyboard.press('Control+Shift+\\');
  await rightTabs.getByRole('tab', { name: 'Storyboard' }).click();
  await expect.poll(() => panelIntercepted).toBe(true);
  await page.keyboard.type('SHOULD_NOT_LEAK_PANEL');
  expect(await scriptEl.innerText()).toBe(beforeText);
  releasePanel();
  await expect(page.locator('aside.sidebar.right .sb-view')).toBeVisible();
  expect(await scriptEl.innerText()).toBe(beforeText);

  // S29: Verify ModalFrame contract across Storyboard dialogs (Preview, Move to shot, Export PDF, Share) in split pane!
  await page.getByRole('button', { name: 'Split right' }).click();
  await choose(page, 'Open storyboard');
  const board = page.locator('.leaf').last().locator('.sb-view:visible');
  await board.getByRole('button', { name: 'Add blank frame' }).click();
  const inspector = board.getByRole('region', { name: 'Frame inspector' });

  const dialogs: { opener: () => ReturnType<Page['locator']>; title: RegExp }[] = [
    { opener: () => inspector.getByRole('button', { name: 'Preview', exact: true }), title: /Preview/ },
    { opener: () => inspector.getByRole('button', { name: 'Move to shot', exact: true }), title: /Move frame to shot/ },
    { opener: () => board.getByRole('button', { name: 'Export PDF', exact: true }), title: /Export storyboard PDF/ },
    { opener: () => board.getByRole('button', { name: 'Manage share links', exact: true }), title: /^Share:/ },
  ];

  const scriptBeforeModals = await page.locator('.leaf').first().locator('.pm-script').innerText();
  for (const { opener, title } of dialogs) {
    const btn = opener();
    await btn.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: title });
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute('aria-modal', 'true');
    await expect(dialog).toHaveAttribute('aria-labelledby', /.+/);
    // Typing while modal open must not leak into split Script.
    await page.keyboard.type('NO_LEAK');
    expect(await page.locator('.leaf').first().locator('.pm-script').innerText()).toBe(scriptBeforeModals);
    // Tab & Shift+Tab stay trapped inside modal.
    await page.keyboard.press('Tab');
    await expect(dialog.locator(':focus')).toHaveCount(1);
    await page.keyboard.press('Shift+Tab');
    await expect(dialog.locator(':focus')).toHaveCount(1);
    // Escape closes and returns focus to opener, never script.
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(btn).toBeFocused();
  }
});

test('a held then failed Open Storyboard command blocks script input and retries', async ({ page }, info) => {
  await shotProject(page);
  const manifest = JSON.parse(readFileSync(resolve(process.env.WEB_DIST ?? 'apps/web/dist', '.vite/manifest.json'), 'utf8'));
  const chunk = manifest['src/modules/storyboard/commands.ts'].file;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/' + chunk + '*', async route => {
    if (new URL(route.request().url()).searchParams.has('retry')) return route.continue();
    await held;
    await route.abort();
  });
  const script = page.locator('.pm-script:visible');
  await script.locator('.el').filter({ hasText: 'private action' }).click();
  const before = await script.innerText();
  try {
    const request = page.waitForRequest('**/' + chunk);
    await choose(page, 'Open storyboard');
    await request;
    await page.keyboard.type('MUST STAY OUT OF SCRIPT');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Control+z');
    expect(await script.innerText()).toBe(before);
    await page.screenshot({ path: info.outputPath('held-storyboard-command.png') });
  } finally {
    release();
  }
  const failure = page.locator('.toasts .toast').filter({ hasText: /could not load/i });
  await expect(failure).toBeVisible();
  expect(await script.innerText()).toBe(before);
  await failure.getByRole('button', { name: 'Retry' }).press('Enter');
  await expect(page.locator('.sb-view:visible')).toBeVisible();
});
