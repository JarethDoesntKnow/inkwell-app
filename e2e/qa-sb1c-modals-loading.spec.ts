import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import sharp from 'sharp';
import { createShot, shotProject } from './fixtures/shots';

test.use({ serviceWorkers: 'block' });

const script = (page: Page) => page.locator('.pm-script:visible');

async function pngBuffer(color: string, width = 24, height = 14) {
  return sharp({ create: { width, height, channels: 3, background: color } }).png().toBuffer();
}

async function seedEditableLine(page: Page) {
  await script(page).locator('.el').filter({ hasText: 'private action' }).click();
  await page.keyboard.press('End');
  await page.keyboard.insertText(' SENTINEL.');
  await expect(script(page)).toContainText('SENTINEL.');
  await expect(page.getByText('Saved & synced')).toBeVisible();
}

async function hammerScriptKeys(page: Page) {
  await page.keyboard.type('LEAKED');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Control+z');
}

async function assertScriptUnchanged(page: Page) {
  await expect(script(page)).toContainText('SENTINEL.');
  await expect(script(page)).not.toContainText('LEAKED');
  await expect(script(page)).not.toContainText('LEAK');
}

function holdFirstChunk(page: Page, pattern: string | RegExp) {
  let start!: () => void;
  let release!: () => void;
  let done!: () => void;
  let heldOnce = false;
  const requested = new Promise<void>(resolve => { start = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  const finished = new Promise<void>(resolve => { done = resolve; });
  const handler = async (route: Parameters<Parameters<Page['route']>[1]>[0]) => {
    if (!heldOnce) {
      heldOnce = true;
      start();
      await held;
      try { await route.continue(); } catch {}
      done();
      return;
    }
    try { await route.continue(); } catch {}
  };
  return {
    requested,
    release: () => release(),
    install: () => page.route(pattern, handler),
    uninstall: async () => {
      release();
      if (heldOnce) await finished;
      await page.unroute(pattern, handler);
    },
  };
}

/** Abort initial chunk + modulepreload fetches (without `?retry=`), allowing cache-busted `?retry=` requests through. */
function failUntilRetry(page: Page, pattern: string | RegExp) {
  let aborted = 0;
  const handler = async (route: Parameters<Parameters<Page['route']>[1]>[0]) => {
    if (!route.request().url().includes('retry=')) {
      aborted++;
      await route.abort('failed');
      return;
    }
    await route.continue();
  };
  return {
    hits: () => aborted,
    install: () => page.route(pattern, handler),
    uninstall: () => page.unroute(pattern, handler),
  };
}

async function palettePick(page: Page, query: string) {
  await page.keyboard.press('Control+p');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await expect(palette.getByRole('combobox')).toBeFocused();
  await page.keyboard.type(query);
  await expect(palette.getByRole('option').filter({ hasText: query }).first()).toBeVisible();
  await page.keyboard.press('Enter');
}

async function activeFocusInfo(page: Page) {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el) return { tag: 'null', text: '', inStoryboard: false, inScript: false, inBody: true, leafIndex: -1 };
    return {
      tag: el.tagName.toLowerCase(),
      text: (el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 60),
      inStoryboard: !!el.closest('.sb-view'),
      inScript: !!el.closest('.pm-script'),
      inBody: el === document.body,
      leafIndex: (() => {
        const leaf = el.closest('.leaf');
        if (!leaf) return -1;
        return [...document.querySelectorAll('.leaf')].indexOf(leaf);
      })(),
    };
  });
}

// ---------------------------------------------------------------------------
// 1. Portaled modals focus return: single pane, split panes, desktop & 390px
// ---------------------------------------------------------------------------

test('portaled modals (Preview, Move to shot, Export PDF) return focus in single and split panes at 1400px and 390px', async ({ page }) => {
  await shotProject(page);
  await createShot(page, 'Shot One');
  await page.getByRole('button', { name: 'Open script' }).click();
  await createShot(page, 'Shot Two', 'car leaves');

  await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
  const shot1 = page.locator('.sb-view:visible article.sb-group').filter({ hasText: '1-1 Shot One' });
  await shot1.getByRole('button', { name: 'Add blank frame' }).click();
  const inspector = page.locator('.sb-view:visible').getByRole('region', { name: 'Frame inspector' });
  await inspector.getByLabel('Caption', { exact: true }).fill('Frame A');
  await shot1.getByRole('button', { name: 'Add blank frame' }).click();
  await inspector.getByLabel('Caption', { exact: true }).fill('Frame B');

  for (const width of [1400, 390]) {
    await page.setViewportSize({ width, height: 844 });

    // A. Export PDF modal -> Escape returns focus to Export PDF button.
    const exportBtn = page.locator('.sb-view:visible').getByRole('button', { name: 'Export PDF' });
    await exportBtn.focus();
    await exportBtn.press('Enter');
    const pdfDialog = page.getByRole('dialog', { name: 'Export storyboard PDF' });
    await expect(pdfDialog).toBeVisible();
    if (width === 390) {
      await page.screenshot({ path: 'test-results/qa-sb1c-out/modal-pdf-390.png' });
    }
    await page.keyboard.press('Escape');
    await expect(pdfDialog).toHaveCount(0);
    await expect(exportBtn).toBeFocused();

    // B. Export PDF modal -> Download PDF closes modal and returns focus to Export PDF button.
    await exportBtn.click();
    await expect(pdfDialog).toBeVisible();
    const dl = page.waitForEvent('download');
    await pdfDialog.getByRole('button', { name: 'Download PDF' }).click();
    await dl;
    await expect(pdfDialog).toHaveCount(0);
    await expect(exportBtn).toBeFocused();

    // C. Preview modal from card button -> ArrowRight -> Escape returns focus to card Preview button.
    const cardPreviewBtn = shot1.locator('.sb-card').first().getByRole('button', { name: 'Preview' });
    await cardPreviewBtn.focus();
    await cardPreviewBtn.press('Enter');
    const previewDialog = page.getByRole('dialog', { name: /Preview/ });
    await expect(previewDialog).toBeVisible();
    await expect(previewDialog).toContainText('Frame 1 of 2');
    await page.keyboard.press('ArrowRight');
    await expect(previewDialog).toContainText('Frame 2 of 2');
    if (width === 390) {
      await page.screenshot({ path: 'test-results/qa-sb1c-out/modal-preview-390.png' });
    }
    await page.keyboard.press('Escape');
    await expect(previewDialog).toHaveCount(0);
    await expect(cardPreviewBtn).toBeFocused();

    // D. Preview modal from inspector -> stacked Ctrl+P palette -> Escape returns to Preview -> Escape returns to inspector Preview button.
    const inspPreviewBtn = inspector.getByRole('button', { name: 'Preview', exact: true });
    await inspPreviewBtn.click();
    await expect(previewDialog).toBeVisible();
    await page.keyboard.press('Control+p');
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    await expect(palette).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(palette).toHaveCount(0);
    await expect(previewDialog).toBeVisible();
    const focusedInPreview = await page.evaluate(() => !!document.activeElement?.closest('.modal'));
    expect(focusedInPreview).toBe(true);
    await page.keyboard.press('Escape');
    await expect(previewDialog).toHaveCount(0);
    await expect(inspPreviewBtn).toBeFocused();

    // E. Move to shot modal from inspector -> Cancel returns focus to Move to shot button.
    const moveBtn = inspector.getByRole('button', { name: 'Move to shot' });
    await moveBtn.click();
    const moveDialog = page.getByRole('dialog', { name: 'Move frame to shot' });
    await expect(moveDialog).toBeVisible();
    if (width === 390) {
      await page.screenshot({ path: 'test-results/qa-sb1c-out/modal-move-390.png' });
    }
    await moveDialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(moveDialog).toHaveCount(0);
    await expect(moveBtn).toBeFocused();
  }

  // F. Split pane: Script on left, Storyboard on right, at desktop 1400px and narrow 390px.
  await page.setViewportSize({ width: 1400, height: 844 });
  await page.getByRole('button', { name: 'Split right' }).click();
  const leftLeaf = page.locator('.leaf').nth(0);
  const rightLeaf = page.locator('.leaf').nth(1);
  await leftLeaf.getByRole('tab').filter({ hasText: 'Coverage' }).first().click();
  await expect(leftLeaf.locator('.pm-script')).toBeVisible();
  await expect(rightLeaf.locator('.sb-view')).toBeVisible();

  for (const width of [1400, 390]) {
    await page.setViewportSize({ width, height: 844 });
    if (width === 390) {
      await page.screenshot({ path: 'test-results/qa-sb1c-out/split-script-storyboard-390.png' });
    }

    const rightExport = rightLeaf.getByRole('button', { name: 'Export PDF' });
    await rightExport.click();
    await expect(page.getByRole('dialog', { name: 'Export storyboard PDF' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(rightExport).toBeFocused();
    expect((await activeFocusInfo(page)).leafIndex).toBe(1);

    const rightPreview = rightLeaf.locator('.sb-inspector').getByRole('button', { name: 'Preview', exact: true });
    await rightPreview.click();
    await expect(page.getByRole('dialog', { name: /Preview/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(rightPreview).toBeFocused();
    expect((await activeFocusInfo(page)).leafIndex).toBe(1);

    const rightMove = rightLeaf.locator('.sb-inspector').getByRole('button', { name: 'Move to shot' });
    await rightMove.click();
    const moveDialog = page.getByRole('dialog', { name: 'Move frame to shot' });
    await expect(moveDialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(rightMove).toBeFocused();
    expect((await activeFocusInfo(page)).leafIndex).toBe(1);
  }
});

// ---------------------------------------------------------------------------
// 2. Focus return after confirming Move to shot or Restore on a Recovery frame (opener unmounts!)
// ---------------------------------------------------------------------------

test('confirming Move to shot or Restore on a Recovery frame keeps focus inside Storyboard (not body or split Script)', async ({ page }) => {
  await shotProject(page);
  await createShot(page, 'Shot Alpha');
  await page.getByRole('button', { name: 'Open script' }).click();
  await createShot(page, 'Shot Beta', 'car leaves');

  await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
  const alphaGroup = page.locator('.sb-view:visible article.sb-group').filter({ hasText: '1-1 Shot Alpha' });
  await alphaGroup.getByRole('button', { name: 'Add blank frame' }).click();
  const inspector = page.locator('.sb-view:visible').getByRole('region', { name: 'Frame inspector' });
  await inspector.getByLabel('Caption', { exact: true }).fill('Recoverable frame');
  await inspector.getByRole('button', { name: 'Delete frame' }).click();
  const recovery = page.getByRole('region', { name: 'Recovery' });
  await expect(recovery).toBeVisible();

  // Single pane: click Move to shot directly on the Recovery card, then confirm move.
  await recovery.getByRole('button', { name: 'Move to shot' }).click();
  const moveDialog = page.getByRole('dialog', { name: 'Move frame to shot' });
  await expect(moveDialog).toBeVisible();
  await moveDialog.getByRole('radio', { name: /2-1 Shot Beta/ }).check();
  await moveDialog.getByRole('button', { name: 'Move frame' }).click();
  await expect(moveDialog).toHaveCount(0);

  const singlePaneFocus = await activeFocusInfo(page);
  expect.soft(singlePaneFocus.inBody, `Single pane: Focus dropped to body after moving Recovery card: ${JSON.stringify(singlePaneFocus)}`).toBe(false);
  expect.soft(singlePaneFocus.inStoryboard, `Single pane: Focus left Storyboard after moving Recovery card: ${JSON.stringify(singlePaneFocus)}`).toBe(true);

  // Also check Restore frame on a Recovery card (unmounts the Restore button without moving focus).
  await inspector.getByRole('button', { name: 'Delete frame' }).click();
  await expect(recovery).toBeVisible();
  await recovery.getByRole('button', { name: 'Restore frame' }).click();
  await expect(recovery).toHaveCount(0);
  const restoreFocus = await activeFocusInfo(page);
  expect.soft(restoreFocus.inBody, `Single pane: Focus dropped to body after Restore frame on Recovery card: ${JSON.stringify(restoreFocus)}`).toBe(false);
  expect.soft(restoreFocus.inStoryboard, `Single pane: Focus left Storyboard after Restore frame on Recovery card: ${JSON.stringify(restoreFocus)}`).toBe(true);

  // Split pane (Script on left, Storyboard on right):
  await page.getByRole('button', { name: 'Split right' }).click();
  const leftLeaf = page.locator('.leaf').nth(0);
  const rightLeaf = page.locator('.leaf').nth(1);
  await leftLeaf.getByRole('tab').filter({ hasText: 'Coverage' }).first().click();
  await expect(leftLeaf.locator('.pm-script')).toBeVisible();

  await rightLeaf.locator('.sb-inspector').getByRole('button', { name: 'Delete frame' }).click();
  const rightRecovery = rightLeaf.locator('.sb-recovery');
  await expect(rightRecovery).toBeVisible();
  await rightRecovery.getByRole('button', { name: 'Move to shot' }).click();
  await expect(moveDialog).toBeVisible();
  await moveDialog.getByRole('radio', { name: /1-1 Shot Alpha/ }).check();
  await moveDialog.getByRole('button', { name: 'Move frame' }).click();
  await expect(moveDialog).toHaveCount(0);

  const splitFocus = await activeFocusInfo(page);
  expect.soft(splitFocus.inScript, `Split pane: Focus jumped into the Script editor in the other pane! ${JSON.stringify(splitFocus)}`).toBe(false);
  expect.soft(splitFocus.inStoryboard, `Split pane: Focus did not stay in Storyboard after moving Recovery frame: ${JSON.stringify(splitFocus)}`).toBe(true);
});

// ---------------------------------------------------------------------------
// 3. Portaled modals triggered via Command Palette & Hotkey focus return
// ---------------------------------------------------------------------------

test('portaled modals opened via Command Palette and bound hotkey return focus to Storyboard', async ({ page }) => {
  await shotProject(page);
  await createShot(page, 'Palette Shot');
  await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
  const group = page.locator('.sb-view:visible article.sb-group').filter({ hasText: '1-1 Palette Shot' });
  await group.getByRole('button', { name: 'Add blank frame' }).click();

  // Command palette -> Export storyboard PDF -> Escape returns focus to opener button.
  const searchInput = page.locator('.sb-filters:visible').getByLabel('Search');
  await searchInput.focus();
  await palettePick(page, 'Export storyboard PDF');
  const pdfDialog = page.getByRole('dialog', { name: 'Export storyboard PDF' });
  await expect(pdfDialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(pdfDialog).toHaveCount(0);
  expect.soft(await activeFocusInfo(page), 'Command palette -> Export storyboard PDF focus return').toMatchObject({ inStoryboard: true, inBody: false });

  // Command palette -> Move frame to shot -> Escape returns focus to opener.
  await searchInput.focus();
  await palettePick(page, 'Move frame to shot');
  const moveDialog = page.getByRole('dialog', { name: 'Move frame to shot' });
  await expect(moveDialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(moveDialog).toHaveCount(0);
  expect.soft(await activeFocusInfo(page), 'Command palette -> Move frame to shot focus return').toMatchObject({ inStoryboard: true, inBody: false });

  // Bind a custom hotkey (Alt+Shift+E) to Export storyboard PDF in Settings -> Hotkeys, then launch via hotkey!
  await page.keyboard.press('Control+,');
  const settings = page.getByRole('dialog', { name: /Settings|Appearance|Hotkeys|Account/i });
  await expect(settings).toBeVisible();
  await settings.getByRole('button', { name: 'Hotkeys' }).click();
  await settings.getByLabel('Filter hotkeys').fill('Export storyboard PDF');
  const row = settings.locator('.setting').filter({ hasText: 'Export storyboard PDF' });
  await row.locator('button.hotkey-btn').click();
  await page.keyboard.press('Alt+Shift+E');
  await expect(row.locator('button.hotkey-btn')).toHaveText(/Alt\+Shift\+E/i);
  await page.keyboard.press('Escape');
  await expect(settings).toHaveCount(0);

  // Single pane: Focus a button in Storyboard, press Alt+Shift+E -> Export PDF opens -> Escape must return focus to that button!
  const addBtn = group.getByRole('button', { name: 'Add blank frame' });
  await addBtn.focus();
  await page.keyboard.press('Alt+Shift+E');
  await expect(pdfDialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(pdfDialog).toHaveCount(0);
  const hotkeyFocus = await activeFocusInfo(page);
  expect.soft(hotkeyFocus.inBody, `Single pane: Hotkey -> Export PDF dropped focus to body: ${JSON.stringify(hotkeyFocus)}`).toBe(false);
  expect.soft(hotkeyFocus.inStoryboard, `Single pane: Hotkey -> Export PDF lost focus from Storyboard: ${JSON.stringify(hotkeyFocus)}`).toBe(true);

  // Split pane (Script left, Storyboard right): activate Storyboard pane, focus button, press Alt+Shift+E -> Escape must return to Storyboard, NOT jump to Script or body!
  await page.getByRole('button', { name: 'Split right' }).click();
  const leftLeaf = page.locator('.leaf').nth(0);
  const rightLeaf = page.locator('.leaf').nth(1);
  await leftLeaf.getByRole('tab').filter({ hasText: 'Coverage' }).first().click();
  await expect(leftLeaf.locator('.pm-script')).toBeVisible();
  await rightLeaf.getByRole('tab', { name: /Storyboard/ }).click();
  const rightAddBtn = rightLeaf.getByRole('button', { name: 'Add blank frame' });
  await rightAddBtn.focus();
  await page.keyboard.press('Alt+Shift+E');
  await expect(pdfDialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(pdfDialog).toHaveCount(0);
  const splitHotkeyFocus = await activeFocusInfo(page);
  expect.soft(splitHotkeyFocus.inScript, `Split pane: Hotkey -> Export PDF jumped focus into Script editor in the other pane! ${JSON.stringify(splitHotkeyFocus)}`).toBe(false);
  expect.soft(splitHotkeyFocus.inStoryboard, `Split pane: Hotkey -> Export PDF lost focus from Storyboard: ${JSON.stringify(splitHotkeyFocus)}`).toBe(true);
});

// ---------------------------------------------------------------------------
// 4. Script input blocking while Storyboard command, view, panel, or modal loads (S21, S25, S28)
// ---------------------------------------------------------------------------

test('no keystroke reaches the script while Storyboard command, view, panel, or share modal is loading or open', async ({ page }) => {
  await shotProject(page);
  await createShot(page, 'Guard Shot');
  await page.getByRole('button', { name: 'Open script' }).click();
  await seedEditableLine(page);

  // A. Hold Storyboard Right Sidebar panel chunk (Panel-*.js) while clicking Storyboard right sidebar tab.
  const panelGate = holdFirstChunk(page, '**/assets/Panel-*.js');
  await panelGate.install();
  try {
    await page.getByRole('tablist', { name: 'Right sidebar views' }).getByRole('tab', { name: 'Storyboard' }).click();
    await panelGate.requested;
    await hammerScriptKeys(page);
  } finally {
    panelGate.release();
    await panelGate.uninstall();
  }
  await expect(page.locator('aside.sidebar.right .sb-view')).toBeVisible();
  await assertScriptUnchanged(page);

  // Switch Right Sidebar away from Storyboard so next reload doesn't preload Storyboard Panel/View chunks!
  await page.getByRole('tablist', { name: 'Right sidebar views' }).getByRole('tab', { name: 'Links' }).click();

  // B. Hold Storyboard View chunk (View-*.js) on a fresh reload so View chunk isn't cached, click Storyboard in editor overlay.
  await page.reload();
  await expect(script(page)).toContainText('SENTINEL.');
  await script(page).locator('.el').filter({ hasText: 'SENTINEL.' }).click();
  const viewGate = holdFirstChunk(page, '**/assets/View-*.js');
  await viewGate.install();
  try {
    await page.locator('.shot-overlay').getByRole('button', { name: 'Storyboard', exact: true }).click();
    await viewGate.requested;
    await hammerScriptKeys(page);
  } finally {
    viewGate.release();
    await viewGate.uninstall();
  }
  await expect(page.locator('.sb-view:visible')).toBeVisible();
  await page.getByRole('button', { name: 'Open script' }).click();
  await assertScriptUnchanged(page);

  // C. Hold Storyboard `Open storyboard` command chunk (navigation-*.js) on fresh reload via Command Palette.
  await page.locator('.leaf .tab').filter({ hasText: 'Storyboard' }).locator('.tab-close').click();
  // builder: The command has its own lazy entry, independent of navigation used by the view.
  const manifest = JSON.parse(readFileSync(resolve(process.env.WEB_DIST ?? 'apps/web/dist', '.vite/manifest.json'), 'utf8'));
  const storyboardNavUrl = '**/' + manifest['src/modules/storyboard/commands.ts'].file;
  await expect(script(page)).toContainText('SENTINEL.');
  await script(page).locator('.el').filter({ hasText: 'SENTINEL.' }).click();
  const navGate = holdFirstChunk(page, storyboardNavUrl + '*');
  await navGate.install();
  try {
    await palettePick(page, 'Open storyboard');
    await navGate.requested;
    await hammerScriptKeys(page);
  } finally {
    navGate.release();
    await navGate.uninstall();
  }
  await expect(page.locator('.sb-view:visible')).toBeVisible();
  await page.getByRole('button', { name: 'Open script' }).click();
  await assertScriptUnchanged(page);

  // D. Split pane: Script on left, Storyboard on right. Hold share.links ModalEntry-*.js when clicking Manage share links;
  // also hammer keys while Preview, Move to shot, and Export PDF modals are open.
  await page.locator('.leaf').getByRole('tab', { name: /Storyboard/ }).click();
  await page.locator('.sb-view:visible article.sb-group').first().getByRole('button', { name: 'Add blank frame' }).click();
  await page.getByRole('button', { name: 'Split right' }).click();
  const leftLeaf = page.locator('.leaf').nth(0);
  const rightLeaf = page.locator('.leaf').nth(1);
  await leftLeaf.getByRole('tab').filter({ hasText: 'Coverage' }).first().click();
  await expect(leftLeaf.locator('.pm-script')).toBeVisible();

  const shareGate = holdFirstChunk(page, '**/assets/ModalEntry-*.js');
  await shareGate.install();
  try {
    await rightLeaf.getByRole('button', { name: 'Manage share links' }).click();
    await shareGate.requested;
    await hammerScriptKeys(page);
  } finally {
    shareGate.release();
    await shareGate.uninstall();
  }
  await expect(page.getByRole('dialog', { name: /Share/i })).toBeVisible();
  await page.keyboard.press('Escape');
  await assertScriptUnchanged(page);

  for (const [btnName, dialogName] of [
    ['Preview', /Preview/],
    ['Move to shot', 'Move frame to shot'],
    ['Export PDF', 'Export storyboard PDF'],
  ] as const) {
    const scope = btnName === 'Export PDF' ? rightLeaf : rightLeaf.locator('.sb-inspector');
    await scope.getByRole('button', { name: btnName, exact: true }).click();
    const dlg = page.getByRole('dialog', { name: dialogName });
    await expect(dlg).toBeVisible();
    await hammerScriptKeys(page);
    await page.keyboard.press('Control+f');
    await expect(leftLeaf.locator('.find-bar')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(dlg).toHaveCount(0);
    await assertScriptUnchanged(page);
  }
});

// ---------------------------------------------------------------------------
// 5a. Chunk failure containment & Retry recovery for Storyboard action, view, panel, and share (S27, SB14)
// ---------------------------------------------------------------------------

test('failed Storyboard chunks (action, view, panel, share) are contained and Retry recovers them', async ({ page, browser }) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Chunk Shot');

  await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
  const group = page.locator('.sb-view:visible article.sb-group').filter({ hasText: '1-1 Chunk Shot' });
  const img = await pngBuffer('teal');
  await group.getByLabel('Add image frame to 1-1').setInputFiles({ name: 'chunk.png', mimeType: 'image/png', buffer: img });
  const inspector = page.locator('.sb-view:visible').getByRole('region', { name: 'Frame inspector' });
  await expect(inspector.locator('img.sb-image[src^="/api/"]')).toBeVisible({ timeout: 20_000 });
  await inspector.getByLabel('Caption', { exact: true }).fill('Chunk recovery frame');
  await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();

  await expect.poll(async () => (await page.request.get(`/api/docs/${docId}/storyboard/pdf`)).ok()).toBe(true);
  const shareRes = await page.request.post(`/api/projects/${projectId}/share-links`, { data: { kind: 'storyboard', docId } });
  expect(shareRes.ok(), await shareRes.text()).toBe(true);
  const { link } = await shareRes.json() as { link: { url: string } };

  // Close Storyboard & Shot list tabs so only Script remains open on reload.
  await page.getByRole('button', { name: 'Open script' }).click();
  for (const label of ['Storyboard', 'Shot list']) {
    const closeBtn = page.locator('.leaf .tab').filter({ hasText: label }).locator('.tab-close');
    if (await closeBtn.count()) await closeBtn.first().click();
  }
  await page.reload();
  await expect(script(page)).toBeVisible();

  // A. Fail ShotAction-*.js on Script overlay -> script remains usable, Retry recovers Storyboard button.
  const actionFail = failUntilRetry(page, '**/assets/ShotAction-*.js*');
  await actionFail.install();
  await page.reload();
  await expect(script(page)).toBeVisible();
  const actionAlert = page.locator('.shot-overlay .module-recovery[role="alert"]');
  await expect(actionAlert).toBeVisible();
  await actionAlert.getByRole('button', { name: 'Retry' }).click();
  await expect(page.locator('.shot-overlay').getByRole('button', { name: 'Storyboard', exact: true })).toBeVisible();
  await actionFail.uninstall();

  // B. Fail View-*.js when opening Storyboard tab -> contained with Retry + passes axe -> Retry loads Storyboard!
  const viewFail = failUntilRetry(page, '**/assets/View-*.js*');
  await viewFail.install();
  await page.locator('.shot-overlay').getByRole('button', { name: 'Storyboard', exact: true }).click();
  const viewRecovery = page.locator('.workspace .module-recovery[role="alert"]:visible');
  await expect(viewRecovery).toBeVisible();
  await expect(viewRecovery).toContainText(/could not load/i);
  const viewRecoveryAxe = await new AxeBuilder({ page }).include('.module-recovery').analyze();
  expect(viewRecoveryAxe.violations.map(v => v.id)).toEqual([]);
  await viewRecovery.getByRole('button', { name: 'Retry' }).click();
  await expect(page.locator('.sb-view:visible')).toBeVisible();
  await viewFail.uninstall();

  // C. Fail Panel-*.js when opening Right Sidebar Storyboard tab -> contained with Retry -> Retry loads panel!
  await page.getByRole('button', { name: 'Open script' }).click();
  await page.locator('.leaf .tab').filter({ hasText: 'Storyboard' }).locator('.tab-close').first().click();
  await page.reload();
  await expect(script(page)).toBeVisible();
  const panelFail = failUntilRetry(page, '**/assets/Panel-*.js*');
  await panelFail.install();
  await page.getByRole('tablist', { name: 'Right sidebar views' }).getByRole('tab', { name: 'Storyboard' }).click();
  const panelRecovery = page.locator('aside.sidebar.right .module-recovery[role="alert"]');
  await expect(panelRecovery).toBeVisible();
  await expect(script(page)).toBeVisible();
  await panelRecovery.getByRole('button', { name: 'Retry' }).click();
  await expect(page.locator('aside.sidebar.right .sb-view')).toBeVisible();
  await panelFail.uninstall();

  // D. Fail Shared-*.js on public Storyboard share page -> contained with Retry -> Retry loads shared storyboard!
  const guest = await browser.newContext({ serviceWorkers: 'block' });
  try {
    const shared = await guest.newPage();
    const sharedFail = failUntilRetry(shared, '**/assets/Shared-*.js*');
    await sharedFail.install();
    await shared.goto(link.url);
    const shareRecovery = shared.locator('.module-recovery[role="alert"]');
    await expect(shareRecovery).toBeVisible();
    await shareRecovery.getByRole('button', { name: 'Retry' }).click();
    await expect(shared.getByText('Chunk recovery frame')).toBeVisible();
    await sharedFail.uninstall();
  } finally {
    await guest.close();
  }
});

// ---------------------------------------------------------------------------
// 5b. Open storyboard command chunk Retry recovery in production build (S27, SB14)
// ---------------------------------------------------------------------------

test('failed Open storyboard command chunk is contained and Retry recovers it', async ({ page }) => {
  await shotProject(page);
  await createShot(page, 'Cmd Retry Shot');
  await page.getByRole('button', { name: 'Open script' }).click();
  for (const label of ['Storyboard', 'Shot list']) {
    const closeBtn = page.locator('.leaf .tab').filter({ hasText: label }).locator('.tab-close');
    if (await closeBtn.count()) await closeBtn.first().click();
  }

  // builder: The command has its own lazy entry, independent of navigation used by the view.
  const manifest = JSON.parse(readFileSync(resolve(process.env.WEB_DIST ?? 'apps/web/dist', '.vite/manifest.json'), 'utf8'));
  const storyboardNavUrl = '**/' + manifest['src/modules/storyboard/commands.ts'].file;
  const navFail = failUntilRetry(page, storyboardNavUrl + '*');
  await navFail.install();
  await palettePick(page, 'Open storyboard');
  const toast = page.locator('.toasts .toast').filter({ hasText: /could not load/i });
  await expect(toast).toBeVisible();
  await expect(script(page)).toBeVisible();

  // Clicking Retry fetches the command chunk with ?retry=... (200) and MUST open Storyboard.
  await toast.getByRole('button', { name: 'Retry' }).click();
  await expect(page.locator('.sb-view:visible')).toBeVisible();
  await navFail.uninstall();
});
