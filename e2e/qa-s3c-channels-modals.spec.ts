import { expect, test, type Page } from '@playwright/test';
import { createShot, shotProject } from './fixtures/shots';

test.use({ serviceWorkers: 'block' });

const script = (page: Page) => page.locator('.pm-script:visible');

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

async function failOnce(page: Page, pattern: string | RegExp) {
  let hits = 0;
  await page.route(pattern, async route => {
    hits += 1;
    if (hits === 1) await route.abort('failed');
    else await route.continue();
  });
  return () => hits;
}

async function palettePick(page: Page, query: string) {
  await page.keyboard.press('Control+p');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await expect(palette.getByRole('combobox')).toBeFocused();
  await page.keyboard.type(query);
  await expect(palette.getByRole('option').filter({ hasText: query }).first()).toBeVisible();
  await page.keyboard.press('Enter');
}

// ---------------------------------------------------------------------------
// 1. Held chunk input blocking across every launch channel (S21, S25)
// ---------------------------------------------------------------------------

test('S25 held lazy chunks across hotkey, palette, ribbon, toolbar, ShellSlot, and context menu block script input', async ({ page }) => {
  await shotProject(page);
  await seedEditableLine(page);

  // Channel A: Hotkey (Ctrl+Alt+S -> history/commandActions)
  const snapGate = holdFirstChunk(page, '**/assets/commandActions-*.js');
  await snapGate.install();
  try {
    await page.keyboard.press('Control+Alt+s');
    await snapGate.requested;
    await hammerScriptKeys(page);
  } finally {
    snapGate.release();
    await snapGate.uninstall();
  }
  await expect(page.getByRole('dialog', { name: 'Save draft' })).toBeVisible();
  await page.keyboard.press('Escape');
  await assertScriptUnchanged(page);

  // Channel B: Command palette -> lazy command (Export / print -> transfer/commandActions)
  await script(page).locator('.el').filter({ hasText: 'SENTINEL.' }).click();
  const exportGate = holdFirstChunk(page, '**/assets/commandActions-*.js');
  await exportGate.install();
  try {
    await palettePick(page, 'Export / print');
    await exportGate.requested;
    await hammerScriptKeys(page);
  } finally {
    exportGate.release();
    await exportGate.uninstall();
  }
  await expect(page.getByRole('dialog', { name: /Export/i })).toBeVisible();
  await page.keyboard.press('Escape');
  await assertScriptUnchanged(page);

  // Channel C: Ribbon button (Account settings -> Settings-*.js)
  await script(page).locator('.el').filter({ hasText: 'SENTINEL.' }).click();
  const settingsGate = holdFirstChunk(page, '**/assets/Settings-*.js');
  await settingsGate.install();
  try {
    await page.getByRole('button', { name: 'Account settings' }).click();
    await settingsGate.requested;
    await hammerScriptKeys(page);
  } finally {
    settingsGate.release();
    await settingsGate.uninstall();
  }
  await expect(page.getByRole('dialog', { name: /Account|Appearance|Hotkeys|Settings/i })).toBeVisible();
  await page.keyboard.press('Escape');
  await assertScriptUnchanged(page);

  // Channel D: Script overlay toolbar button (Create shot from selection -> AnchorModal-*.js)
  await script(page).locator('.el').filter({ hasText: 'SENTINEL.' }).click();
  const anchorGate = holdFirstChunk(page, '**/assets/AnchorModal-*.js');
  await anchorGate.install();
  try {
    await page.getByRole('button', { name: 'Create shot from selection', exact: true }).click();
    await anchorGate.requested;
    await hammerScriptKeys(page);
  } finally {
    anchorGate.release();
    await anchorGate.uninstall();
  }
  await expect(page.getByRole('dialog', { name: 'Create shot from selection' })).toBeVisible();
  await page.keyboard.press('Escape');
  await assertScriptUnchanged(page);

  // Channel E: FilesPane toolbar button (Share -> Share-*.js)
  await script(page).locator('.el').filter({ hasText: 'SENTINEL.' }).click();
  const shareGate = holdFirstChunk(page, '**/assets/Share-*.js');
  await shareGate.install();
  try {
    await page.getByRole('button', { name: 'Share', exact: true }).click();
    await shareGate.requested;
    await hammerScriptKeys(page);
  } finally {
    shareGate.release();
    await shareGate.uninstall();
  }
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await assertScriptUnchanged(page);

  // Channel F: ShellSlot modal (FilterDialog -> FilterModal-*.js)
  await script(page).locator('.el').filter({ hasText: 'SENTINEL.' }).click();
  const filterGate = holdFirstChunk(page, '**/assets/FilterModal-*.js');
  await filterGate.install();
  try {
    await palettePick(page, 'Filter: custom by line type');
    await filterGate.requested;
    await hammerScriptKeys(page);
  } finally {
    filterGate.release();
    await filterGate.uninstall();
  }
  await expect(page.getByRole('dialog')).toContainText(/Show only these line types/);
  await page.keyboard.press('Escape');
  await assertScriptUnchanged(page);

  // Channel G: Context menu (FilesPane right-click -> Open as cards -> Cards-*.js)
  await script(page).locator('.el').filter({ hasText: 'SENTINEL.' }).click();
  const cardsGate = holdFirstChunk(page, '**/assets/Cards-*.js');
  await cardsGate.install();
  try {
    await page.getByRole('tree', { name: 'Project files' }).getByRole('treeitem').first().click({ button: 'right' });
    await page.getByRole('menu').getByRole('button', { name: 'Open as cards' }).click();
    await cardsGate.requested;
    await hammerScriptKeys(page);
  } finally {
    cardsGate.release();
    await cardsGate.uninstall();
  }
  await expect(page.getByRole('tab', { name: /Cards: Coverage/i })).toBeVisible();
  await page.getByRole('tab', { name: 'Coverage', exact: true }).click();
  await assertScriptUnchanged(page);

});

test('S25 missed channel: right sidebar panel (Shots -> Panel.js) while loading must not let Ctrl+Z undo script', async ({ page }) => {
  await shotProject(page);
  await seedEditableLine(page);
  const panelGate = holdFirstChunk(page, '**/assets/Panel-*.js');
  await panelGate.install();
  try {
    await page.getByRole('tab', { name: 'Shots' }).click();
    await panelGate.requested;
    await hammerScriptKeys(page);
  } finally {
    panelGate.release();
    await panelGate.uninstall();
  }
  await expect(page.locator('.sidebar.right')).toContainText('Shot list');
  await assertScriptUnchanged(page);
});

// Channels Round 2 missed: hotkey-launched lazy sidebar panel & lazy editor overlay!
test('S25 missed channel: Ctrl+Shift+F (Search sidebar hotkey) while SearchPane chunk loads must not leak typing into script', async ({ page }) => {
  await shotProject(page);
  await seedEditableLine(page);
  const searchGate = holdFirstChunk(page, '**/assets/SearchPane-*.js');
  await searchGate.install();
  try {
    await page.keyboard.press('Control+Shift+f');
    await searchGate.requested;
    await hammerScriptKeys(page);
  } finally {
    searchGate.release();
    await searchGate.uninstall();
  }
  await expect(page.locator('.sidebar.left input')).toBeVisible();
  await assertScriptUnchanged(page);
});

test('S25 missed channel: Ctrl+Shift+G (Tag breakdown element) while TagBubble chunk loads must not overwrite selected script text', async ({ page }) => {
  await shotProject(page);
  // builder: prior specs in the full Playwright run persist breakdown.mode=true on the shared
  // admin user, which preloads TagBubble-*.js during shotProject() before tagGate.install().
  // Reset breakdown.mode to false and reload so TagBubble-*.js is unloaded when the gate starts.
  const bmOn = page.getByRole('button', { name: 'Breakdown mode · turn off' });
  if (await bmOn.isVisible()) {
    await page.request.patch('/api/me', { data: { prefs: { breakdownMode: false, extensions: { 'breakdown.mode': { version: 1, value: false } } } } });
    await page.reload();
    await expect(script(page)).toContainText('private action');
    await expect(page.getByText('Saved & synced')).toBeVisible();
  }
  await seedEditableLine(page);
  // Select the word SENTINEL in the script
  await script(page).locator('.el').filter({ hasText: 'SENTINEL.' }).click();
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowLeft');
  for (let i = 0; i < 'SENTINEL'.length; i += 1) await page.keyboard.press('Shift+ArrowLeft');

  const tagGate = holdFirstChunk(page, '**/assets/TagBubble-*.js');
  await tagGate.install();
  try {
    await page.keyboard.press('Control+Shift+g');
    await tagGate.requested;
    await hammerScriptKeys(page);
  } finally {
    tagGate.release();
    await tagGate.uninstall();
  }
  await page.keyboard.press('Escape');
  await assertScriptUnchanged(page);
});

// ---------------------------------------------------------------------------
// 2. Failed chunk loads and Retry recovery (B70, B71, S20)
// ---------------------------------------------------------------------------

test('failed lazy command chunk for reports.open (panes.js) recovers on Retry toast click', async ({ page }) => {
  await shotProject(page);
  await failOnce(page, '**/assets/panes-*.js');
  await page.getByRole('button', { name: 'Reports', exact: true }).click();
  const toast = page.locator('.toast').filter({ hasText: /could not load/i });
  await expect(toast).toBeVisible();
  await toast.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByRole('tab', { name: /Reports/i })).toBeVisible({ timeout: 5000 });
});

test('failed lazy command chunk for formatting.element.scene (changeElementType.js) recovers on Retry toast click', async ({ page }) => {
  await shotProject(page);
  await seedEditableLine(page);
  await failOnce(page, '**/assets/changeElementType-*.js');
  await palettePick(page, 'Element: Scene Heading');
  const toast = page.locator('.toast').filter({ hasText: /could not load/i });
  await expect(toast).toBeVisible();
  await toast.getByRole('button', { name: 'Retry' }).click();
  await expect(page.locator('.toast').filter({ hasText: /could not load/i })).toHaveCount(0, { timeout: 5000 });
});

test('failed Settings modal chunk (useShellBoundary) stays contained in a recovery dialog and recovers on Retry', async ({ page }, info) => {
  await shotProject(page);
  await seedEditableLine(page);
  await failOnce(page, '**/assets/Settings-*.js');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: info.outputPath('settings-chunk-fail.png') });
  // Must NOT blank the app: workspace must remain rendered and a proper Recovery dialog with Retry/Close must appear
  await expect(script(page)).toContainText('SENTINEL.');
  const dialog = page.getByRole('dialog', { name: 'Module unavailable' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByRole('dialog', { name: /Account|Appearance|Hotkeys|Settings/i })).toBeVisible();
});

test('failed left sidebar panel chunk (SearchPane, useSidebarBoundary) stays contained and recovers on Retry', async ({ page }, info) => {
  await shotProject(page);
  await seedEditableLine(page);
  await failOnce(page, '**/assets/SearchPane-*.js');
  await page.getByRole('tab', { name: 'Search' }).click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: info.outputPath('left-sidebar-chunk-fail.png') });
  await expect(script(page)).toContainText('SENTINEL.');
  const alert = page.locator('.sidebar.left [role="alert"]');
  await expect(alert).toBeVisible();
  await expect(alert.getByRole('button', { name: 'Retry' })).toBeVisible({ timeout: 3000 });
  await alert.getByRole('button', { name: 'Retry' }).click();
  await expect(page.locator('.sidebar.left input')).toBeVisible();
});

test('failed right sidebar panel chunk (Stats, useSidebarBoundary) offers Retry and recovers', async ({ page }, info) => {
  await shotProject(page);
  await failOnce(page, '**/assets/Production-Reports-*.js');
  await page.getByRole('tab', { name: 'Statistics' }).click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: info.outputPath('right-sidebar-stats-fail.png') });
  const alert = page.locator('.sidebar.right [role="alert"]');
  await expect(alert).toBeVisible();
  await expect(alert.getByRole('button', { name: 'Retry' })).toBeVisible({ timeout: 3000 });
  await alert.getByRole('button', { name: 'Retry' }).click();
  await expect(page.locator('.sidebar.right')).toContainText(/Words|Pages|Scenes/i);
});

test('failed ShellSlot FilterModal chunk shows a proper recovery dialog on top with Close and Retry that recovers', async ({ page }, info) => {
  await shotProject(page);
  await seedEditableLine(page);
  await failOnce(page, '**/assets/FilterModal-*.js');
  await palettePick(page, 'Filter: custom by line type');
  await page.waitForTimeout(300);
  await page.screenshot({ path: info.outputPath('filter-modal-chunk-fail.png') });
  const dialog = page.getByRole('dialog', { name: 'Module unavailable' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Close' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByRole('dialog')).toContainText(/Show only these line types/);
});

test('failed Shots sidebar panel chunk (Panel.js) recovers cleanly on Retry', async ({ page }) => {
  await shotProject(page);
  await failOnce(page, '**/assets/Panel-*.js');
  await page.getByRole('tab', { name: 'Shots' }).click();
  const alert = page.locator('.sidebar.right [role="alert"]');
  await expect(alert).toBeVisible();
  await alert.getByRole('button', { name: 'Retry' }).click();
  await expect(page.locator('.sidebar.right')).toContainText('Shot list');
});

// ---------------------------------------------------------------------------
// 3. Modal stacking, nested modals, ReadAloud, and focus return
// ---------------------------------------------------------------------------

test('modal stacking: Ctrl+P over FilterDialog and nested Export modal restore focus layer by layer', async ({ page }) => {
  await shotProject(page);
  await seedEditableLine(page);

  await palettePick(page, 'Filter: custom by line type');
  const filterDialog = page.getByRole('dialog').filter({ hasText: /Show only these line types/ });
  await expect(filterDialog).toBeVisible();

  await page.keyboard.press('Control+p');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await expect(palette.getByRole('combobox')).toBeFocused();

  await page.keyboard.type('Export / print');
  await page.keyboard.press('Enter');
  const exportDialog = page.getByRole('dialog').filter({ hasText: /Final Draft \(\.fdx\)/i });
  await expect(exportDialog).toBeVisible();
  await expect(filterDialog).toBeVisible();

  // Escape closes top modal (Export) and returns focus inside FilterDialog
  await page.keyboard.press('Escape');
  await expect(exportDialog).toHaveCount(0);
  await expect(filterDialog).toBeVisible();
  const focusInFilter = await filterDialog.evaluate(el => el.contains(document.activeElement));
  expect(focusInFilter).toBe(true);

  // Second Escape closes FilterDialog and returns focus to script
  await page.keyboard.press('Escape');
  await expect(filterDialog).toHaveCount(0);
  await expect(script(page)).toBeFocused();
});

test('stacked ModalFrame dialogs have unique aria-labelledby IDs (no duplicate #modal-title)', async ({ page }) => {
  await shotProject(page);
  await seedEditableLine(page);

  await palettePick(page, 'Filter: custom by line type');
  await expect(page.getByRole('dialog').filter({ hasText: /Show only these line types/ })).toBeVisible();
  await palettePick(page, 'Export / print');
  await expect(page.getByRole('dialog').filter({ hasText: /Final Draft \(\.fdx\)/i })).toBeVisible();

  const ids = await page.locator('[role="dialog"] [id]').evaluateAll(els => els.map(e => e.id));
  const titleIds = ids.filter(id => id === 'modal-title');
  expect(titleIds.length, 'stacked ModalFrame dialogs must not share duplicate id="modal-title"').toBeLessThanOrEqual(1);
});

test('modal stacking: Ctrl+P over store modals (AnchorModal, Shortcuts->Settings, ShareLinks) returns focus cleanly', async ({ page }) => {
  await shotProject(page);
  await seedEditableLine(page);

  // 1. AnchorModal -> Ctrl+P -> Escape -> focus returns to script
  await script(page).locator('.el').filter({ hasText: 'SENTINEL.' }).click();
  await page.getByRole('button', { name: 'Create shot from selection', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Create shot from selection' })).toBeVisible();
  await page.keyboard.press('Control+p');
  await expect(page.getByRole('dialog', { name: 'Command palette' }).getByRole('combobox')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(script(page)).toBeFocused();

  // 2. Shortcuts -> Customize (Settings) -> Escape -> focus returns to ribbon Shortcuts button
  const shortcutsBtn = page.getByRole('button', { name: 'Keyboard shortcuts' });
  await shortcutsBtn.click();
  await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
  await page.getByRole('button', { name: 'Customize…' }).click();
  await expect(page.getByRole('dialog', { name: /Account|Appearance|Hotkeys|Settings/i })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(shortcutsBtn).toBeFocused();

  // 3. ShareLinks modal from Shot list -> Ctrl+P -> Escape -> focus returns to Share button
  await createShot(page, 'Stack shot');
  const shareBtn = page.getByRole('button', { name: 'Manage share links' });
  await shareBtn.click();
  await expect(page.getByRole('dialog', { name: /Share:/ })).toBeVisible();
  await page.keyboard.press('Control+p');
  await expect(page.getByRole('dialog', { name: 'Command palette' }).getByRole('combobox')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(shareBtn).toBeFocused();
});

test('ReadAloud dialog receives focus, closes on Escape, and restores focus to script', async ({ page }, info) => {
  await shotProject(page);
  await seedEditableLine(page);

  await page.keyboard.press('Control+Alt+r');
  const readAloud = page.getByRole('dialog', { name: 'ReadAloud' });
  await expect(readAloud).toBeVisible();
  await page.screenshot({ path: info.outputPath('readaloud-open.png') });
  const focusInside = await readAloud.evaluate(el => el.contains(document.activeElement));
  expect(focusInside).toBe(true);

  await page.keyboard.press('Escape');
  await expect(readAloud).toHaveCount(0);
  await expect(script(page)).toBeFocused();
});

test('Ctrl+P pressed over a held modal lazy command (Export) is not hijacked when Export finishes loading', async ({ page }) => {
  await shotProject(page);
  await seedEditableLine(page);
  const gate = holdFirstChunk(page, '**/assets/commandActions-*.js');
  await gate.install();
  try {
    await page.keyboard.press('Control+Alt+e');
    await gate.requested;
    await page.keyboard.press('Control+p');
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    await expect(palette.getByRole('combobox')).toBeFocused();
    gate.release();
    await page.waitForTimeout(400);
    await expect(palette).toBeVisible();
  } finally {
    gate.release();
    await gate.uninstall();
  }
});
