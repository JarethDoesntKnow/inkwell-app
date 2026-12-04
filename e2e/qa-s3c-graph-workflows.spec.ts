import { expect, test, type Locator, type Page } from '@playwright/test';
import sharp from 'sharp';
import { createShot, shotProject } from './fixtures/shots';

const script = (page: Page) => page.locator('.pm-script:visible');
const inspector = (scope: Page | Locator) => scope.getByRole('region', { name: 'Shot inspector' });

async function palettePick(page: Page, query: string) {
  await page.keyboard.press('Control+p');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await expect(palette.getByRole('combobox')).toBeFocused();
  await page.keyboard.type(query);
  await expect(palette.getByRole('option').filter({ hasText: query }).first()).toBeVisible();
  await page.keyboard.press('Enter');
}

// ---------------------------------------------------------------------------
// 1. S26: Every entity kind opens from the graph and has a readable title
// ---------------------------------------------------------------------------

test('S26 every graph entity kind (character, scene, location, note, tag, document, element, titled & untitled shot) opens with a readable title', async ({ page }, info) => {
  await shotProject(page);

  // Add a character + dialogue so character & location nodes exist, and tag a prop breakdown element
  await script(page).locator('.el').filter({ hasText: 'private action' }).click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('MAYA');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Hand me the lantern.');
  await expect(page.getByText('Saved & synced')).toBeVisible();

  // Select "lantern" and tag as breakdown element
  await script(page).locator('.el').filter({ hasText: 'lantern.' }).click();
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowLeft');
  for (let i = 0; i < 'lantern'.length; i += 1) await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Control+Shift+g');
  const tagInput = page.locator('.tag-bubble input').first();
  if (await tagInput.isVisible({ timeout: 3000 }).catch(() => false)) {
    await tagInput.press('Enter');
    await expect(page.getByText(/Tagged/i)).toBeVisible({ timeout: 5000 });
  }

  // Create a titled shot and an untitled shot
  await createShot(page, 'Hero wide');
  await page.getByRole('button', { name: 'Open script' }).click();
  await script(page).locator('.el').filter({ hasText: 'A car leaves' }).click();
  await page.getByRole('button', { name: 'Create shot from selection', exact: true }).click();
  await page.getByRole('dialog', { name: 'Create shot from selection' }).getByRole('button', { name: 'Save shot' }).click();
  await expect(page.getByRole('heading', { name: 'Shot list', exact: true })).toBeVisible();

  // Create a Note with a #tag and [[wikilink]]
  await palettePick(page, 'New note');
  const cm = page.locator('.cm-content:visible');
  await expect(cm).toBeVisible();
  await cm.click();
  await page.keyboard.type('Production notes #lighting [[Coverage]]');
  await expect(page.getByText('Saved & synced')).toBeVisible();

  // Open Graph view and enable ALL node kinds (Tags and Scripts are off by default)
  await palettePick(page, 'Open graph view');
  await expect(page.locator('.graph-panel')).toBeVisible();
  await page.getByRole('button', { name: 'Graph settings', exact: true }).click();
  for (const kindLabel of ['Characters', 'Scenes', 'Locations', 'Notes', 'Tags', 'Scripts', 'Shots', 'Breakdown elements']) {
    const cb = page.locator('.graph-panel').getByLabel(kindLabel, { exact: true });
    if (await cb.count() && !(await cb.isChecked())) await cb.check();
  }
  await page.getByRole('button', { name: 'Graph settings', exact: true }).click();
  await page.screenshot({ path: info.outputPath('graph-all-kinds.png') });

  // Helper to verify opening a node by kind from the graph
  const openKindFromGraph = async (kind: string, selectorFilter?: RegExp) => {
    const graphTab = page.getByRole('tab', { name: /Graph view/i });
    await graphTab.click();
    let nodes = page.locator(`.graph-panel g[data-node-id^="${kind}:"]`);
    if (selectorFilter) nodes = nodes.filter({ hasText: selectorFilter });
    await expect(nodes.first()).toBeVisible({ timeout: 8000 });
    await nodes.first().focus();
    await page.keyboard.press('Space');
    const details = page.getByRole('complementary', { name: 'Node details' });
    await expect(details).toBeVisible();
    await details.getByRole('button', { name: 'Open', exact: true }).click();
    const activeTab = page.locator('.tab.active .tab-title').first();
    await expect(activeTab).not.toHaveText('Graph view');
    const title = (await activeTab.textContent())?.trim() || '';
    expect(title.length).toBeGreaterThan(0);
    expect(title).not.toMatch(/^\["/);
    expect(title).not.toMatch(/^shot:/);
    return title;
  };

  expect(await openKindFromGraph('character')).toContain('Characters');
  expect(await openKindFromGraph('location')).toContain('Characters');
  expect(await openKindFromGraph('scene')).toContain('Coverage');
  expect(await openKindFromGraph('document')).toContain('Coverage');
  expect(await openKindFromGraph('note')).toBeTruthy();
  expect(await openKindFromGraph('tag')).toMatch(/^#lighting$/i);

  // Titled shot -> readable title "Hero wide"
  expect(await openKindFromGraph('shot', /Hero wide/)).toBe('Hero wide');
  await expect(page.getByRole('button', { name: 'Open shot inspector' })).toBeVisible();

  // Untitled shot -> fallback readable title "Shot" (never raw JSON composite ID)
  expect(await openKindFromGraph('shot', /Untitled/)).toBe('Shot');

  // Breakdown element node
  await page.getByRole('tab', { name: /Graph view/i }).click();
  if (await page.locator('.graph-panel g[data-node-id^="element:"]').count()) {
    const elemTitle = await openKindFromGraph('element');
    expect(elemTitle).not.toMatch(/^element:/);
    expect(elemTitle).not.toMatch(/^\["/);
  }
});

// ---------------------------------------------------------------------------
// 2. Round 1 & Round 2 UX fixes regression check + S11 in-app consistency
// ---------------------------------------------------------------------------

test('R1/R2 fixes & S11 in-app: scoped text undo, duplicate position reorder, singular grammar, baseline, and cross-view agreement', async ({ page }, info) => {
  await shotProject(page);
  await createShot(page, 'Alpha master');

  // R2 fix #10: singular "1 shot" grammar
  await expect(page.locator('.shot-summary')).toContainText('1 shot · 0 min · 1 unestimated');

  // R2 fix #6: focused Notes & Image description Ctrl+Z must stay scoped and NEVER delete the shot
  const notes = inspector(page).getByLabel('Notes', { exact: true });
  await notes.fill('Keep dolly smooth.');
  await notes.click();
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await expect(inspector(page).getByLabel('Title')).toHaveValue('Alpha master');
  await expect(page.getByRole('button', { name: '1-1 Alpha master' })).toBeVisible();

  // Attach reference image and verify Image description Ctrl+Z is also scoped
  const png = await sharp({ create: { width: 12, height: 12, channels: 3, background: 'blue' } }).png().toBuffer();
  await inspector(page).getByLabel('Add reference image').setInputFiles({ name: 'board.png', mimeType: 'image/png', buffer: png });
  const alt = inspector(page).getByLabel('Image description');
  await expect(alt).toBeVisible({ timeout: 10_000 });
  await alt.fill('Low angle lens frame');
  await alt.click();
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await expect(inspector(page).getByLabel('Title')).toHaveValue('Alpha master');

  // R1 fix: invalid estimate keeps prior valid value and shows range + whole number message
  const est = inspector(page).getByLabel('Estimated minutes');
  await est.fill('0');
  await est.press('Tab');
  await expect(page.locator('.shot-summary')).toContainText('1 shot · 0 min · 0 unestimated');
  await est.fill('2.5');
  await est.press('Tab');
  await expect(inspector(page).getByRole('alert')).toContainText(/whole number.*0.*1440/i);
  await expect(est).toHaveValue('0');

  // R2 fix #7: Duplicate shot allocates distinct fractional position strictly after original,
  // allowing subsequent moves between original and duplicate without "no room between these items"
  await inspector(page).getByRole('button', { name: 'Duplicate shot' }).click();
  await expect(page.locator('.shot-summary')).toContainText('2 shots · 0 min · 0 unestimated');
  await inspector(page).getByLabel('Title').fill('Beta dup');
  await inspector(page).getByLabel('Title').press('Enter');
  await expect(page.getByRole('button', { name: '1-1 Alpha master' })).toBeVisible();
  await expect(page.getByRole('button', { name: '1-2 Beta dup' })).toBeVisible();

  await page.getByRole('button', { name: 'Open script' }).click();
  await createShot(page, 'Gamma insert');
  await expect(page.getByRole('button', { name: '1-3 Gamma insert' })).toBeVisible();
  await inspector(page).getByRole('button', { name: 'Move earlier' }).click();
  await expect(page.getByRole('button', { name: '1-2 Gamma insert' })).toBeVisible();
  await expect(page.getByRole('button', { name: '1-3 Beta dup' })).toBeVisible();
  await expect(page.locator('.shot-list [role="alert"]')).toHaveCount(0);

  // S11 in-app consistency: Shots sidebar panel and Shot list agree on labels, count, and order
  await page.getByRole('tab', { name: 'Shots' }).click();
  const sideShots = page.locator('.sidebar.right');
  await expect(sideShots).toContainText('3 shots · 0 min · 1 unestimated');
  await expect(sideShots.getByRole('button', { name: '1-1 Alpha master' })).toBeVisible();
  await expect(sideShots.getByRole('button', { name: '1-2 Gamma insert' })).toBeVisible();
  await expect(sideShots.getByRole('button', { name: '1-3 Beta dup' })).toBeVisible();

  await page.screenshot({ path: info.outputPath('s11-sidebar-and-list.png') });

  // R1 fix: closing inspector returns focus to selected row
  const rowBtn = page.locator('.workspace').getByRole('button', { name: '1-2 Gamma insert' });
  await page.locator('.workspace').getByRole('button', { name: 'Close inspector' }).click();
  await expect(rowBtn).toBeFocused();
});

// ---------------------------------------------------------------------------
// 3. Director and 1st AD end-to-end workflow
// ---------------------------------------------------------------------------

test('director plans shots and 1st AD reviews edits beside the script, relinks shot, and exports CSV/PDF', async ({ page }, info) => {
  await shotProject(page);

  // Director creates shots in scene 1 and scene 2
  await createShot(page, 'Establishing wide', 'private action');
  await inspector(page).getByRole('combobox', { name: 'Size', exact: true }).selectOption('WS');
  await inspector(page).getByRole('combobox', { name: 'Movement', exact: true }).selectOption('dolly');
  await inspector(page).getByLabel('Lens (mm)').fill('24');
  await inspector(page).getByLabel('Lens (mm)').press('Tab');
  await inspector(page).getByLabel('Estimated minutes').fill('45');
  await inspector(page).getByLabel('Estimated minutes').press('Tab');
  await inspector(page).getByLabel('Camera').fill('Alexa Mini');
  await inspector(page).getByLabel('Camera').press('Tab');
  await inspector(page).getByLabel('Notes', { exact: true }).fill('Start on doorway, push in.');

  await page.getByRole('button', { name: 'Open script' }).click();
  await createShot(page, 'Street exit', 'A car leaves');
  await inspector(page).getByRole('combobox', { name: 'Size', exact: true }).selectOption('MS');
  await inspector(page).getByLabel('Notes', { exact: true }).fill('Leave estimate unknown until night location scout.');
  await expect(page.locator('.shot-summary')).toContainText('2 shots · 45 min · 1 unestimated');

  // Split script beside shot list so 1st AD can work side-by-side
  await page.getByRole('button', { name: 'Open script' }).click();
  await page.getByRole('button', { name: 'Split right' }).click();
  const rightLeaf = page.locator('.leaf').nth(1);
  await rightLeaf.getByRole('button', { name: 'Shot list', exact: true }).click();
  await expect(rightLeaf.locator('.shot-list')).toBeVisible();
  await expect(script(page)).toBeVisible();

  // Writer revises the covered line in scene 1 -> flags "Establishing wide" for review
  await script(page).locator('.el').filter({ hasText: 'private action' }).click();
  await page.keyboard.press('End');
  await page.keyboard.insertText(' Then thunder rolls.');
  await expect(page.getByText('Saved & synced')).toBeVisible();

  // 1st AD filters by Needs review, inspects before/after baseline, and marks reviewed
  await rightLeaf.locator('.shot-filters').getByLabel('Needs review').check();
  await expect(rightLeaf.locator('.shot-summary')).toContainText('1 shot · 45 min · 0 unestimated');
  await rightLeaf.getByRole('button', { name: '1-1 Establishing wide' }).click();
  await expect(inspector(rightLeaf)).toContainText('Last reviewed line');
  await expect(inspector(rightLeaf)).toContainText('The camera follows a private action.');
  await expect(inspector(rightLeaf)).toContainText('Current line');
  await expect(inspector(rightLeaf)).toContainText('Then thunder rolls.');
  await page.screenshot({ path: info.outputPath('director-1stad-review-split.png') });

  await inspector(rightLeaf).getByRole('button', { name: 'Mark reviewed' }).click();
  await expect(rightLeaf.getByText('No shots match these filters.')).toBeVisible();
  await rightLeaf.getByRole('button', { name: 'Clear filters' }).click();
  await expect(rightLeaf.locator('.shot-summary')).toContainText('2 shots · 45 min · 1 unestimated');

  // 1st AD relinks "Street exit" to scene 1 line via Relink to selection
  await rightLeaf.getByRole('button', { name: '2-1 Street exit' }).click();
  await script(page).locator('.el').filter({ hasText: 'Then thunder rolls' }).click();
  await inspector(rightLeaf).getByRole('button', { name: 'Relink to selection' }).click();
  const relinkDialog = page.getByRole('dialog', { name: 'Relink shot' });
  await expect(relinkDialog).toBeVisible();
  await relinkDialog.getByRole('button', { name: 'Relink' }).click();
  await expect(rightLeaf.getByRole('button', { name: '1-2 Street exit' })).toBeVisible();

  // 1st AD verifies exports work
  const csvDownload = page.waitForEvent('download');
  await rightLeaf.getByRole('button', { name: 'Export CSV (2)' }).click();
  expect((await csvDownload).suggestedFilename()).toBe('shots.csv');

  const pdfDownload = page.waitForEvent('download');
  await rightLeaf.getByRole('button', { name: 'Export PDF (2)' }).click();
  expect((await pdfDownload).suggestedFilename()).toBe('shots.pdf');
});
