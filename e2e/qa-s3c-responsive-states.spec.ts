import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import sharp from 'sharp';
import { asAdmin, newUserContext } from './helpers';
import { createShot, shotProject } from './fixtures/shots';

test.use({ serviceWorkers: 'block' });

const inspector = (page: Page | Locator) => page.getByRole('region', { name: 'Shot inspector' });

async function setTheme(page: Page, theme: 'dark' | 'light') {
  const current = await page.evaluate(() => document.documentElement.dataset.theme);
  if (current === theme) return;
  await page.keyboard.press('Control+p');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await expect(palette.getByRole('combobox')).toBeFocused();
  await page.keyboard.type('Toggle light/dark theme');
  await expect(palette.getByRole('option').filter({ hasText: 'Toggle light/dark theme' }).first()).toBeVisible();
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
}

async function assertAxeClean(page: Page, context: string, include?: string) {
  let builder = new AxeBuilder({ page });
  if (include) builder = builder.include(include);
  const results = await builder.analyze();
  const summary = results.violations.map(v => `${v.id} (${v.impact}): ${v.help} [${v.nodes.length} nodes: ${v.nodes.slice(0, 2).map(n => `${n.target.join(' ')} :: ${n.failureSummary}`).join(' | ')}]`);
  expect(summary, `axe violations in ${context}`).toEqual([]);
}

async function overflowCheck(page: Page) {
  return page.locator('.shot-list').evaluateAll(lists => lists.flatMap((list, idx) => {
    const pane = list.getBoundingClientRect();
    return [...list.querySelectorAll<HTMLElement>('button, label, select, input, h1, h2, .shot-summary')]
      .filter(el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden')
      .filter(el => {
        const box = el.getBoundingClientRect();
        return box.right > pane.right + 2 || box.left < pane.left - 2;
      })
      .map(el => `pane${idx}:${el.tagName}:${(el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 32)} (el=${Math.round(el.getBoundingClientRect().right)} > pane=${Math.round(pane.right)})`);
  }));
}

// ---------------------------------------------------------------------------
// 1. S18 + S19: Split panes at 390 px in BOTH themes with asserted axe scans
// ---------------------------------------------------------------------------

test('S18/S19 split shot panes at 390 px in dark and light themes keep notes live, navigation pane-local, and pass axe', async ({ page }, info) => {
  await shotProject(page);
  await createShot(page, 'Master split', 'private action');
  await page.getByRole('button', { name: 'Open script' }).click();
  await createShot(page, 'Street split', 'A car leaves');

  // Split the shot list tab into two side-by-side panes, preserving initial selection
  await page.getByRole('button', { name: 'Split right' }).click();
  const leaves = page.locator('.leaf');
  await expect(leaves).toHaveCount(2);

  // Verify S18: both panes start on the selected shot ("Street split"), shared notes stay live,
  // and navigating to another shot in pane 2 stays pane-local
  await expect(leaves.nth(0).locator('.shot-inspector').getByLabel('Title')).toHaveValue('Street split');
  await expect(leaves.nth(1).locator('.shot-inspector').getByLabel('Title')).toHaveValue('Street split');

  await leaves.nth(0).locator('.shot-inspector').getByLabel('Notes', { exact: true }).fill('Live split note');
  await expect(leaves.nth(1).locator('.shot-inspector').getByLabel('Notes', { exact: true })).toHaveValue('Live split note');

  await leaves.nth(1).getByRole('button', { name: '1-1 Master split' }).click();
  await expect(leaves.nth(0).locator('.shot-inspector').getByLabel('Title')).toHaveValue('Street split');
  await expect(leaves.nth(1).locator('.shot-inspector').getByLabel('Title')).toHaveValue('Master split');

  // Resize to 390 px mobile width with split panes STILL open
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(200);

  for (const theme of ['dark', 'light'] as const) {
    await setTheme(page, theme);
    await page.waitForTimeout(100);
    await page.screenshot({ path: info.outputPath(`split-390-${theme}.png`) });
    await assertAxeClean(page, `split-390-${theme}`);
    const overflows = await overflowCheck(page);
    expect(overflows, `clipped/overflowing controls in 390px split (${theme})`).toEqual([]);
  }
});

// ---------------------------------------------------------------------------
// 2. S19: Keyboard-only usage across both themes with asserted axe scans
// ---------------------------------------------------------------------------

test('S19 keyboard-only shot workflow passes axe on shot workspace in both themes and restores focus on close', async ({ page }, info) => {
  await shotProject(page);
  await createShot(page, 'Keyboard wide', 'private action');

  for (const theme of ['dark', 'light'] as const) {
    await setTheme(page, theme);
    await assertAxeClean(page, `shot-workspace-${theme}`, '.workspace');
  }

  // Filter via keyboard to empty, clear via keyboard, close inspector via keyboard -> focus returns to row
  const search = page.locator('.shot-filters').getByLabel('Search');
  await search.focus();
  await page.keyboard.type('zzzz-nonexistent');
  await expect(page.getByText('No shots match these filters.')).toBeVisible();
  const clearBtn = page.getByRole('button', { name: 'Clear filters' });
  await clearBtn.focus();
  await page.keyboard.press('Enter');
  await expect(search).toBeFocused();
  await expect(page.getByRole('button', { name: '1-1 Keyboard wide' })).toBeVisible();

  const closeBtn = page.getByRole('button', { name: 'Close inspector' });
  await closeBtn.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: '1-1 Keyboard wide' })).toBeFocused();
  await page.screenshot({ path: info.outputPath('keyboard-after-close.png') });
});

test('S19 full-page desktop axe check in dark and light themes', async ({ page }, info) => {
  await shotProject(page);
  await createShot(page, 'Contrast check', 'private action');

  for (const theme of ['dark', 'light'] as const) {
    await setTheme(page, theme);
    await page.screenshot({ path: info.outputPath(`desktop-full-${theme}.png`) });
    await assertAxeClean(page, `desktop-full-${theme}`);
  }
});

// ---------------------------------------------------------------------------
// 3. S20: Empty, loading, error, recovery states & Viewer's view
// ---------------------------------------------------------------------------

test('S20 empty, loading, error, recovery states and viewer read-only view (including empty viewer & axe)', async ({ page, browser }, info) => {
  // 3A. Loading state when opening Shot list chunk for the first time
  await asAdmin(page);
  const { project } = await (await page.request.post('/api/projects', { data: { name: 'StatesProj' } })).json();
  const emptyImport = await page.request.post('/api/projects/' + project.id + '/import', {
    multipart: { file: { name: 'Empty.fountain', mimeType: 'text/plain', buffer: Buffer.from('Just an action line with no heading.') } },
  });
  const { document: emptyDoc } = await emptyImport.json();
  await page.goto('/p/' + project.id + '/d/' + emptyDoc.id);
  await expect(page.getByText('Saved & synced')).toBeVisible();

  // Hold ShotList chunk briefly to verify explicit loading state renders cleanly
  let releaseShotList!: () => void;
  let shotListSeen!: () => void;
  let shotListDone!: () => void;
  const shotListReq = new Promise<void>(res => { shotListSeen = res; });
  const shotListHeld = new Promise<void>(res => { releaseShotList = res; });
  const shotListFinished = new Promise<void>(res => { shotListDone = res; });
  let heldOnce = false;
  const holdHandler = async (route: Parameters<Parameters<Page['route']>[1]>[0]) => {
    if (!heldOnce) {
      heldOnce = true;
      shotListSeen();
      await shotListHeld;
      try { await route.continue(); } catch {}
      shotListDone();
      return;
    }
    try { await route.continue(); } catch {}
  };
  await page.route('**/assets/View-*.js', holdHandler);
  try {
    await page.getByRole('button', { name: 'Shot list', exact: true }).click();
    await shotListReq;
    await expect(page.locator('.workspace')).toContainText(/Loading/i);
  } finally {
    releaseShotList();
    if (heldOnce) await shotListFinished;
    await page.unroute('**/assets/View-*.js', holdHandler);
  }
  await expect(page.getByText('Add a scene heading in the script to start planning shots.')).toBeVisible();

  // 3B. Invite a viewer to the same project and verify viewer sees read-only empty state
  const { ctx: viewerCtx, page: viewerPage } = await newUserContext(browser, 'Viewer S3C', `viewer-s3c-${Date.now()}@example.com`);
  try {
    const viewerMe = await (await viewerPage.request.get('/api/me')).json();
    await page.request.post(`/api/projects/${project.id}/members`, { data: { email: viewerMe.user.email, role: 'viewer' } });

    await viewerPage.goto('/p/' + project.id + '/d/' + emptyDoc.id);
    await expect(viewerPage.locator('.pm-script:visible')).toContainText('action line');
    // Viewer must NOT see "Create shot from selection" button in overlay
    await expect(viewerPage.getByRole('button', { name: 'Create shot from selection' })).toHaveCount(0);
    await viewerPage.getByRole('button', { name: 'Shot list', exact: true }).click();
    await expect(viewerPage.getByText('This script has no scenes yet.')).toBeVisible();
    await expect(viewerPage.getByText(/Create shot|Add a scene/i)).toHaveCount(0);

    // Import a real script with 2 scenes into the same project
    const realImport = await page.request.post('/api/projects/' + project.id + '/import', {
      multipart: { file: { name: 'Real.fountain', mimeType: 'text/plain', buffer: Buffer.from('INT. LAB - DAY\n\nA beaker bubbles.\n\nEXT. ROOF - NIGHT\n\nWind howls.') } },
    });
    const { document: realDoc } = await realImport.json();

    // Viewer opens shot list with scenes but 0 shots
    await viewerPage.goto('/p/' + project.id + '/d/' + realDoc.id);
    await expect(viewerPage.locator('.pm-script:visible')).toContainText('beaker bubbles');
    await viewerPage.getByRole('button', { name: 'Shot list', exact: true }).click();
    await expect(viewerPage.getByText('No shots have been added to this script yet.')).toBeVisible();

    // Editor opens realDoc, creates a shot with lens + notes + unknown time + image, tests error & recovery states
    await page.goto('/p/' + project.id + '/d/' + realDoc.id);
    await expect(page.locator('.pm-script:visible')).toContainText('beaker bubbles');
    await createShot(page, 'Beaker CU', 'beaker bubbles');
    await inspector(page).getByLabel('Lens (mm)').fill('85');
    await inspector(page).getByLabel('Lens (mm)').press('Tab');
    await inspector(page).getByLabel('Notes', { exact: true }).fill('Macro focus on bubbles.');
    const png = await sharp({ create: { width: 10, height: 10, channels: 3, background: 'green' } }).png().toBuffer();
    await inspector(page).getByLabel('Add reference image').setInputFiles({ name: 'beaker.png', mimeType: 'image/png', buffer: png });
    await expect(inspector(page).getByLabel('Image description')).toBeVisible({ timeout: 10_000 });

    // Error state: clicking Relink to selection without split script names the problem and next action
    await inspector(page).getByRole('button', { name: 'Relink to selection' }).click();
    await expect(page.locator('.shot-list [role="alert"]')).toContainText(/Split the script beside the shot list/i);

    // Recovery state: Delete shot -> Removed from script -> Restore shot
    await inspector(page).getByRole('button', { name: 'Delete shot' }).click();
    await expect(page.getByRole('heading', { name: 'Removed from script' })).toBeVisible();
    await inspector(page).getByRole('button', { name: 'Restore shot' }).click();
    await expect(page.getByRole('heading', { name: 'Removed from script' })).toHaveCount(0);

    // Viewer sees the shot live in read-only inspector with lens, "Time unknown", notes, and NO edit/share/delete controls
    await expect(viewerPage.getByRole('button', { name: '1-1 Beaker CU' })).toBeVisible({ timeout: 10_000 });
    await viewerPage.getByRole('button', { name: '1-1 Beaker CU' }).click();
    const vInsp = inspector(viewerPage);
    await expect(vInsp).toContainText('Beaker CU');
    await expect(vInsp).toContainText('Lens 85 mm');
    await expect(vInsp).toContainText('Time unknown');
    await expect(vInsp).toContainText('Macro focus on bubbles.');
    await expect(vInsp.getByRole('button', { name: /Delete|Duplicate|Mark reviewed|Relink/i })).toHaveCount(0);
    await expect(viewerPage.getByRole('button', { name: 'Manage share links' })).toHaveCount(0);

    for (const theme of ['dark', 'light'] as const) {
      await setTheme(viewerPage, theme);
      await viewerPage.screenshot({ path: info.outputPath(`viewer-inspector-${theme}.png`) });
      await assertAxeClean(viewerPage, `viewer-inspector-${theme}`, '.workspace');
    }
  } finally {
    await viewerCtx.close();
  }
});
