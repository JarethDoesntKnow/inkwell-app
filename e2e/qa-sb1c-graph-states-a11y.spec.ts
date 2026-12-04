import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import { asAdmin, newUserContext } from './helpers';
import { createShot, shotProject } from './fixtures/shots';

test.use({ serviceWorkers: 'block' });

const OUT = process.env.E2E_OUT || 'test-results/qa-sb1c-out';

async function pngBuffer(color: string, width = 120, height = 68) {
  return sharp({ create: { width, height, channels: 3, background: color } }).png().toBuffer();
}

async function palettePick(page: Page, query: string) {
  await page.keyboard.press('Control+p');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await expect(palette.getByRole('combobox')).toBeFocused();
  await page.keyboard.type(query);
  await expect(palette.getByRole('option').filter({ hasText: query }).first()).toBeVisible();
  await page.keyboard.press('Enter');
  // builder: Palette stays open while lazy commands load; wait for it to close before the next command.
  await expect(palette).toHaveCount(0);
}

async function setTheme(page: Page, theme: 'dark' | 'light') {
  const current = await page.evaluate(() => document.documentElement.dataset.theme);
  if (current === theme) return;
  await palettePick(page, 'Toggle light/dark theme');
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
}

async function assertAxeClean(page: Page, context: string, include?: string, soft = false) {
  let builder = new AxeBuilder({ page });
  if (include) builder = builder.include(include);
  const results = await builder.analyze();
  const summary = results.violations.map(
    v => `${v.id} (${v.impact}): ${v.help} [${v.nodes.length} nodes: ${v.nodes.slice(0, 2).map(n => `${n.target.join(' ')} :: ${n.failureSummary}`).join(' | ')}]`,
  );
  if (soft) expect.soft(summary, `axe violations in ${context}`).toEqual([]);
  else expect(summary, `axe violations in ${context}`).toEqual([]);
}

async function sbOverflowCheck(page: Page) {
  return page.locator('.sb-view:visible').evaluateAll(views => views.flatMap((view, idx) => {
    const pane = view.getBoundingClientRect();
    return [...view.querySelectorAll<HTMLElement>('button, label, select, input, h1, h2, .sb-summary, .sb-card')]
      .filter(el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden')
      .filter(el => {
        const box = el.getBoundingClientRect();
        return box.right > pane.right + 2 || box.left < pane.left - 2;
      })
      .map(el => `view${idx}:${el.tagName}.${el.className}:${(el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 32)} (el=${Math.round(el.getBoundingClientRect().right)} > pane=${Math.round(pane.right)})`);
  }));
}

// ---------------------------------------------------------------------------
// 1. Graph, backlinks, Frame entity open/title, Shot entity frames, Entity chunk failure (S26, S27, SB14)
// ---------------------------------------------------------------------------

test('Graph Frames toggle, Frame entity open/title/backlinks, Shot entity frames, Links panel, and Entity chunk Retry', async ({ page }) => {
  await shotProject(page);
  await createShot(page, 'Hero Master');
  await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();

  const group = page.locator('article.sb-group').filter({ hasText: '1-1 Hero Master' });
  const inspector = page.getByRole('region', { name: 'Frame inspector' });

  // Active captioned image frame.
  const img = await pngBuffer('#e67e22');
  await group.getByLabel('Add image frame to 1-1').setInputFiles({ name: 'lantern.png', mimeType: 'image/png', buffer: img });
  await expect(inspector.locator('img.sb-image[src^="/api/"]')).toBeVisible({ timeout: 25_000 });
  await inspector.getByLabel('Caption', { exact: true }).fill('Lantern enters corridor');
  await inspector.getByLabel('Image description (alt text)').fill('Warm lantern glow');

  // Active blank uncaptioned frame (tests fallback readable tab title "Storyboard frame").
  await group.getByRole('button', { name: 'Add blank frame' }).click();

  // Deleted recovery frame (must NOT appear in Graph!).
  await group.getByRole('button', { name: 'Add blank frame' }).click();
  await inspector.getByLabel('Caption', { exact: true }).fill('DELETED_RECOVERY_NODE');
  await inspector.getByRole('button', { name: 'Delete frame' }).click();
  await expect(page.getByRole('region', { name: 'Recovery' })).toBeVisible();

  // Open Graph view -> confirm Frames is OFF by default.
  await palettePick(page, 'Open graph view');
  await expect(page.locator('.graph-panel')).toBeVisible();
  await expect(page.locator('.graph-panel g[data-node-id^="storyboard-frame:"]')).toHaveCount(0);

  await page.getByRole('button', { name: 'Graph settings', exact: true }).click();
  const framesToggle = page.locator('.graph-panel').getByLabel('Frames', { exact: true });
  await expect(framesToggle).toBeVisible();
  await expect(framesToggle).not.toBeChecked();
  await framesToggle.check();
  const shotsToggle = page.locator('.graph-panel').getByLabel('Shots', { exact: true });
  if (!(await shotsToggle.isChecked())) await shotsToggle.check();
  await page.getByRole('button', { name: 'Graph settings', exact: true }).click();

  // Only the 2 active frames appear (deleted recovery frame excluded).
  const frameNodes = page.locator('.graph-panel g[data-node-id^="storyboard-frame:"]');
  await expect(frameNodes).toHaveCount(2, { timeout: 10_000 });
  await expect(page.locator('.graph-panel')).not.toContainText('DELETED_RECOVERY_NODE');
  await page.screenshot({ path: `${OUT}/qa-sb1c-graph-frames.png` });

  // Open captioned frame from Graph -> check readable tab title, FrameEntity content, backlinks, and axe!
  const openNode = async (selector: string, filterText?: RegExp) => {
    await page.locator('.leaf').getByRole('tab', { name: /Graph view/i }).click();
    let loc = page.locator(`.graph-panel ${selector}`);
    if (filterText) loc = loc.filter({ hasText: filterText });
    await expect(loc.first()).toBeVisible({ timeout: 8_000 });
    await loc.first().focus();
    await page.keyboard.press('Space');
    const details = page.getByRole('complementary', { name: 'Node details' });
    await expect(details).toBeVisible();
    await details.getByRole('button', { name: 'Open', exact: true }).click();
    const activeTab = page.locator('.leaf .tab.active .tab-title').first();
    await expect(activeTab).not.toHaveText('Graph view');
    return (await activeTab.textContent())?.trim() || '';
  };

  const captionedTitle = await openNode('g[data-node-id^="storyboard-frame:"]', /Lantern enters corridor/);
  expect(captionedTitle).toBe('Lantern enters corridor');
  await expect(page.getByRole('region', { name: 'Frame details' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Frame details' })).toContainText('Lantern enters corridor');
  await expect(page.getByRole('region', { name: 'Frame details' })).toContainText('Image description: Warm lantern glow');
  await expect(page.getByRole('button', { name: 'Open in storyboard' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open shot inspector' })).toBeVisible();
  await expect(page.locator('.entity-page:visible')).toContainText('Hero Master');
  await expect(page.locator('.entity-page:visible')).toContainText('Coverage');

  // Check Right Sidebar Links panel also lists backlinks for this Frame entity.
  await page.getByRole('tablist', { name: 'Right sidebar views' }).getByRole('tab', { name: 'Links' }).click();
  await expect(page.locator('aside.sidebar.right')).toContainText('Hero Master');

  await page.screenshot({ path: `${OUT}/qa-sb1c-frame-entity-dark.png` });
  await assertAxeClean(page, 'frame-entity-dark', undefined, true);
  await setTheme(page, 'light');
  await assertAxeClean(page, 'frame-entity-light', undefined, true);
  await setTheme(page, 'dark');

  // Open uncaptioned blank frame from Graph -> fallback readable title "Storyboard frame" (never raw JSON!).
  const blankTitle = await openNode('g[data-node-id^="storyboard-frame:"]', /1-1\.2/);
  expect(blankTitle).toBe('Storyboard frame');
  expect(blankTitle).not.toMatch(/^\["/);
  await expect(page.getByRole('region', { name: 'Frame details' })).toContainText('Blank frame');

  // Open Shot entity -> verify "Storyboard frames (2)" section and backlinks -> clicking frame opens Storyboard to that frame!
  const shotTitle = await openNode('g[data-node-id^="shot:"]', /Hero Master/);
  expect(shotTitle).toBe('Hero Master');
  const shotFramesSection = page.getByRole('region', { name: 'Storyboard frames' });
  await expect(shotFramesSection).toBeVisible();
  await expect(shotFramesSection).toContainText('Storyboard frames (2)');
  await expect(shotFramesSection).toContainText('Lantern enters corridor');
  await assertAxeClean(page, 'shot-entity-with-frames-dark', undefined, true);
  await shotFramesSection.getByRole('button', { name: /Lantern enters corridor/ }).click();
  await expect(page.locator('.sb-view:visible')).toBeVisible();
  await expect(inspector.getByLabel('Caption', { exact: true })).toHaveValue('Lantern enters corridor');

  // Verify live tab title update: edit caption in Storyboard -> open Frame entity tab updates its title!
  await inspector.getByLabel('Caption', { exact: true }).fill('Lantern reaches doorway');
  await expect(page.locator('.leaf .tab .tab-title').filter({ hasText: 'Lantern reaches doorway' })).toBeVisible({ timeout: 5_000 });

  // Entity chunk failure containment & Retry recovery: reload with Frame entity tab active while failing Entity-*.js once per URL!
  await page.locator('.leaf .tab').filter({ hasText: 'Lantern reaches doorway' }).click();
  await expect(page.getByRole('region', { name: 'Frame details' })).toBeVisible();
  const seenEntityUrls = new Set<string>();
  const entityHandler = async (route: Parameters<Parameters<Page['route']>[1]>[0]) => {
    const url = route.request().url().split('?')[0];
    if (!seenEntityUrls.has(url)) {
      seenEntityUrls.add(url);
      await route.abort('failed');
      return;
    }
    await route.continue();
  };
  await page.route('**/assets/Entity-*.js', entityHandler);
  try {
    await page.reload();
    const recovery = page.locator('.workspace .module-recovery[role="alert"]:visible');
    await expect(recovery).toBeVisible({ timeout: 10_000 });
    await recovery.getByRole('button', { name: 'Retry' }).click();
    await expect(page.getByRole('region', { name: 'Frame details' })).toBeVisible({ timeout: 10_000 });
  } finally {
    await page.unroute('**/assets/Entity-*.js', entityHandler);
  }
});

// ---------------------------------------------------------------------------
// 2. Full-page asserted Axe scans (light & dark, 1400px & 390px, modals, split, sidebar panel) + keyboard-only use
// ---------------------------------------------------------------------------

test('Full-page axe scans (light/dark, 1400/390, modals, split, sidebar panel) and keyboard-only workflow', async ({ page }) => {
  await shotProject(page);
  await createShot(page, 'A11y Alpha');
  await page.getByRole('button', { name: 'Open script' }).click();
  await createShot(page, 'A11y Beta', 'car leaves');

  // Keyboard-only open Storyboard via Command Palette.
  await palettePick(page, 'Open storyboard');
  await expect(page.locator('.sb-view:visible')).toBeVisible();

  // Keyboard-only: Add 2 frames to shot 1-1, caption, reorder, delete 2nd so Recovery is also visible.
  const shot1 = page.locator('article.sb-group').filter({ hasText: '1-1 A11y Alpha' });
  const addBlank = shot1.getByRole('button', { name: 'Add blank frame' });
  await addBlank.focus();
  await page.keyboard.press('Enter');
  const inspector = page.getByRole('region', { name: 'Frame inspector' });
  await inspector.getByLabel('Caption', { exact: true }).focus();
  await page.keyboard.type('Keyboard beat one');

  await addBlank.focus();
  await page.keyboard.press('Enter');
  await inspector.getByLabel('Caption', { exact: true }).focus();
  await page.keyboard.type('Keyboard beat two');

  // Keyboard reorder: Move earlier.
  await inspector.getByRole('button', { name: 'Move earlier' }).focus();
  await page.keyboard.press('Enter');
  await expect(inspector.getByRole('heading', { level: 2 })).toHaveText('1-1.1');

  // Keyboard delete -> focus returns to remaining frame's Inspect button, Recovery appears.
  await inspector.getByRole('button', { name: 'Delete frame' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator(':focus')).toHaveText('Inspect');
  await expect(page.getByRole('region', { name: 'Recovery' })).toBeVisible();

  // Full-page axe & overflow matrix at 1400px and 390px in dark and light themes!
  for (const theme of ['dark', 'light'] as const) {
    await setTheme(page, theme);
    for (const width of [1400, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.waitForTimeout(150);
      if (width === 390) {
        await page.screenshot({ path: `${OUT}/qa-sb1c-mobile-390-${theme}.png`, fullPage: true });
      }
      await assertAxeClean(page, `fullpage-${theme}@${width}`, undefined, true);
      const overflows = await sbOverflowCheck(page);
      expect.soft(overflows, `overflow at ${theme}@${width}`).toEqual([]);
    }
  }

  // Full-page axe on open Portaled Modals (Preview, Move to shot, Export PDF) in both themes at 1400px.
  await page.setViewportSize({ width: 1400, height: 844 });
  for (const theme of ['dark', 'light'] as const) {
    await setTheme(page, theme);

    await inspector.getByRole('button', { name: 'Preview', exact: true }).click();
    await expect(page.getByRole('dialog', { name: /Preview/ })).toBeVisible();
    await assertAxeClean(page, `modal-preview-${theme}`, undefined, true);
    await page.keyboard.press('Escape');

    await inspector.getByRole('button', { name: 'Move to shot' }).click();
    await expect(page.getByRole('dialog', { name: 'Move frame to shot' })).toBeVisible();
    await assertAxeClean(page, `modal-move-${theme}`, undefined, true);
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: 'Export PDF' }).click();
    await expect(page.getByRole('dialog', { name: 'Export storyboard PDF' })).toBeVisible();
    await assertAxeClean(page, `modal-pdf-${theme}`, undefined, true);
    await page.keyboard.press('Escape');
  }

  // Probe Right Sidebar Storyboard Panel alongside Storyboard view AND alongside Script view!
  await setTheme(page, 'dark');
  const rightTabs = page.getByRole('tablist', { name: 'Right sidebar views' });
  if (!(await rightTabs.isVisible())) {
    await page.keyboard.press('Control+Shift+\\');
  }
  await expect(rightTabs).toBeVisible();
  await rightTabs.getByRole('tab', { name: 'Storyboard' }).click();
  await expect(page.locator('aside.sidebar.right .sb-view')).toBeVisible();
  await page.screenshot({ path: `${OUT}/qa-sb1c-sidebar-panel-with-board.png` });
  await assertAxeClean(page, 'sidebar-panel-alongside-storyboard-dark', undefined, true);

  await page.locator('.leaf').getByRole('button', { name: 'Open script' }).click();
  await expect(page.locator('.pm-script:visible')).toBeVisible();
  await page.screenshot({ path: `${OUT}/qa-sb1c-sidebar-panel-with-script.png` });
  await assertAxeClean(page, 'sidebar-panel-alongside-script-dark', undefined, true);
  await rightTabs.getByRole('tab', { name: 'Links' }).click();

  // Split Storyboard panes at 390px in both themes.
  await page.locator('.leaf').getByRole('tab', { name: /Storyboard/ }).click();
  await page.getByRole('button', { name: 'Split right' }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  for (const theme of ['dark', 'light'] as const) {
    await setTheme(page, theme);
    await assertAxeClean(page, `split-sb-390-${theme}`, undefined, true);
    const overflows = await sbOverflowCheck(page);
    expect.soft(overflows, `split-sb overflow ${theme}@390`).toEqual([]);
  }
});

// ---------------------------------------------------------------------------
// 3. States: empty (4 variants), loading, error, recovery, and Viewer read-only view
// ---------------------------------------------------------------------------

test('States: all empty states (editor & viewer), loading, upload error, omitted scenes, and populated Viewer view with axe', async ({ page, browser }) => {
  await asAdmin(page);
  const { project } = await (await page.request.post('/api/projects', { data: { name: 'SBStatesProj' } })).json();

  // Doc 1: no scenes at all.
  const noScenesRes = await page.request.post('/api/projects/' + project.id + '/import', {
    multipart: { file: { name: 'NoScenes.fountain', mimeType: 'text/plain', buffer: Buffer.from('Just action, no headings.') } },
  });
  const { document: noScenesDoc } = await noScenesRes.json();

  // Doc 2: scenes but no shots yet.
  const scenesRes = await page.request.post('/api/projects/' + project.id + '/import', {
    multipart: { file: { name: 'WithScenes.fountain', mimeType: 'text/plain', buffer: Buffer.from('INT. STUDIO - DAY\n\nDirector checks monitor.\n\nEXT. LOT - NIGHT\n\nLights fade.') } },
  });
  const { document: scenesDoc } = await scenesRes.json();

  // Doc 3: single scene which we will omit.
  const omitRes = await page.request.post('/api/projects/' + project.id + '/import', {
    multipart: { file: { name: 'OmitMe.fountain', mimeType: 'text/plain', buffer: Buffer.from('INT. VAULT - DAY\n\nDoor seals shut.') } },
  });
  const { document: omitDoc } = await omitRes.json();

  // Invite Viewer user to the project.
  const viewer = await newUserContext(browser, 'Vera Viewer', `sb-viewer-${Date.now()}@example.com`);
  try {
    const viewerMe = await (await viewer.page.request.get('/api/me')).json();
    expect((await page.request.post(`/api/projects/${project.id}/members`, { data: { email: viewerMe.user.email, role: 'viewer' } })).ok()).toBe(true);

    // 3A. Loading state + Empty (no scenes) for Editor.
    await page.goto('/p/' + project.id + '/d/' + noScenesDoc.id);
    await expect(page.getByText('Saved & synced')).toBeVisible();
    let seen!: () => void;
    let release!: () => void;
    let done!: () => void;
    let held = false;
    const reqP = new Promise<void>(r => { seen = r; });
    const holdP = new Promise<void>(r => { release = r; });
    const doneP = new Promise<void>(r => { done = r; });
    const holdHandler = async (route: Parameters<Parameters<Page['route']>[1]>[0]) => {
      if (!held) {
        held = true;
        seen();
        await holdP;
        try { await route.continue(); } catch {}
        done();
        return;
      }
      try { await route.continue(); } catch {}
    };
    await page.route('**/assets/View-*.js', holdHandler);
    try {
      await palettePick(page, 'Open storyboard');
      await reqP;
      await expect(page.locator('.workspace')).toContainText(/Loading/i);
    } finally {
      release();
      if (held) await doneP;
      await page.unroute('**/assets/View-*.js', holdHandler);
    }
    await expect(page.getByText('Add a scene heading in the script to start storyboarding.')).toBeVisible();
    await assertAxeClean(page, 'empty-no-scenes-editor', undefined, true);

    // Viewer on no-scenes doc.
    await viewer.page.goto('/p/' + project.id + '/d/' + noScenesDoc.id);
    await expect(viewer.page.locator('.pm-script:visible')).toContainText('Just action');
    await palettePick(viewer.page, 'Open storyboard');
    await expect(viewer.page.getByText('This script has no scenes yet.')).toBeVisible();
    await expect(viewer.page.locator('.sb-view:visible .sb-summary')).toContainText('View-only access');

    // 3B. Empty (scenes exist, 0 shots) for Editor & Viewer.
    await page.goto('/p/' + project.id + '/d/' + scenesDoc.id);
    await expect(page.getByText('Saved & synced')).toBeVisible();
    await palettePick(page, 'Open storyboard');
    await expect(page.getByText('No shots yet. Create shots in the Shot list to start adding storyboard frames.')).toBeVisible();
    await expect(page.locator('.sb-view:visible .sb-groups').getByRole('button', { name: 'Open shot list' })).toBeVisible();
    await page.screenshot({ path: `${OUT}/qa-sb1c-empty-no-shots.png` });

    await viewer.page.goto('/p/' + project.id + '/d/' + scenesDoc.id);
    await expect(viewer.page.locator('.pm-script:visible')).toContainText('Director checks');
    await palettePick(viewer.page, 'Open storyboard');
    await expect(viewer.page.getByText('No shots have been added to this script yet.')).toBeVisible();

    // 3C. Empty (all scenes omitted) for Editor & Viewer.
    await page.goto('/p/' + project.id + '/d/' + omitDoc.id);
    await expect(page.getByText('Saved & synced')).toBeVisible();
    await page.locator('.pm-script:visible .el-scene').first().click();
    await palettePick(page, 'Omit scene');
    await expect(page.getByText('Saved & synced')).toBeVisible();
    await palettePick(page, 'Open storyboard');
    await expect(page.getByText('Every scene is omitted or cut. Restore a scene in the script to view its storyboard.')).toBeVisible();

    await viewer.page.goto('/p/' + project.id + '/d/' + omitDoc.id);
    await expect(viewer.page.locator('.pm-script:visible')).toBeVisible();
    await palettePick(viewer.page, 'Open storyboard');
    await expect(viewer.page.getByText('Every scene in this script is omitted or cut.')).toBeVisible();

    // 3D. Populated board: Editor adds shots, frames, image, invalid upload error check, deleted frame in Recovery;
    // then verify Viewer's read-only view thoroughly + axe scans!
    await page.goto('/p/' + project.id + '/d/' + scenesDoc.id);
    await expect(page.locator('.pm-script:visible')).toContainText('Director checks');
    await createShot(page, 'Studio Wide', 'Director checks');
    await page.getByRole('button', { name: 'Open script' }).click();
    await createShot(page, 'Lot Empty', 'Lights fade');
    await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();

    const studioGroup = page.locator('.sb-view:visible article.sb-group').filter({ hasText: '1-1 Studio Wide' });
    const inspector = page.locator('.sb-view:visible').getByRole('region', { name: 'Frame inspector' });

    // Upload real image + caption + alt text.
    const png = await pngBuffer('#8e44ad');
    await studioGroup.getByLabel('Add image frame to 1-1').setInputFiles({ name: 'studio.png', mimeType: 'image/png', buffer: png });
    await expect(inspector.locator('img.sb-image[src^="/api/"]')).toBeVisible({ timeout: 25_000 });
    await inspector.getByLabel('Caption', { exact: true }).fill('Director studies monitor');
    await inspector.getByLabel('Image description (alt text)').fill('Purple monitor sketch');

    // Error state: upload unsupported file type -> clear error alert, board remains usable!
    await studioGroup.getByLabel('Add image frame to 1-1').setInputFiles({
      name: 'bad.txt', mimeType: 'text/plain', buffer: Buffer.from('not an image'),
    });
    await expect(page.locator('.sb-view:visible [role="alert"], .sb-view:visible .sb-upload-box')).toBeVisible({ timeout: 10_000 });
    const cancelUpload = inspector.locator('.sb-upload-box').getByRole('button', { name: 'Cancel upload' });
    if (await cancelUpload.count()) await cancelUpload.click();
    await inspector.getByRole('button', { name: 'Delete frame' }).click();

    // Viewer opens populated Storyboard!
    await viewer.page.goto('/p/' + project.id + '/d/' + scenesDoc.id);
    await expect(viewer.page.locator('.pm-script:visible')).toContainText('Director checks');
    await palettePick(viewer.page, 'Open storyboard');
    const vBoard = viewer.page.locator('.sb-view:visible');
    await expect(vBoard).toBeVisible();
    await expect(vBoard.locator('.sb-summary')).toContainText('View-only access');
    await expect(vBoard).toContainText('1-1 Studio Wide');
    await expect(vBoard).toContainText('2-1 Lot Empty');
    await expect(vBoard).toContainText('Director studies monitor');
    await expect(vBoard.locator('img.sb-image[src^="/api/"]').first()).toBeVisible({ timeout: 15_000 });

    // Viewer sees NO edit or share controls!
    await expect(vBoard.getByLabel('Board title')).toHaveCount(0);
    await expect(vBoard.getByRole('button', { name: 'Manage share links' })).toHaveCount(0);
    await expect(vBoard.getByRole('button', { name: 'Add blank frame' })).toHaveCount(0);
    await expect(vBoard.locator('input[type="file"]')).toHaveCount(0);
    await expect(vBoard.locator('.sb-drag')).toHaveCount(0);
    await expect(vBoard.getByRole('button', { name: /Restore frame|Restore shot|Move to shot/i })).toHaveCount(0);

    // Viewer inspects active frame -> read-only Caption & Alt text, no edit buttons, CAN open Preview and Export PDF!
    await vBoard.locator('article.sb-group').first().getByRole('button', { name: 'Inspect' }).click();
    const vInsp = vBoard.getByRole('region', { name: 'Frame inspector' });
    await expect(vInsp).toContainText('Director studies monitor');
    await expect(vInsp).toContainText('Purple monitor sketch');
    await expect(vInsp.locator('textarea')).toHaveCount(0);
    await expect(vInsp.getByRole('button', { name: /Move earlier|Move later|Move to shot|Duplicate frame|Delete frame|Remove image/i })).toHaveCount(0);

    await vInsp.getByRole('button', { name: 'Preview', exact: true }).click();
    const vPreview = viewer.page.getByRole('dialog', { name: /Preview/ });
    await expect(vPreview).toBeVisible();
    await expect(vPreview).toContainText('Director studies monitor');
    await viewer.page.keyboard.press('Escape');
    await expect(vPreview).toHaveCount(0);

    await vBoard.getByRole('button', { name: 'Export PDF' }).click();
    const vPdf = viewer.page.getByRole('dialog', { name: 'Export storyboard PDF' });
    await expect(vPdf).toBeVisible();
    await viewer.page.keyboard.press('Escape');

    for (const theme of ['dark', 'light'] as const) {
      await setTheme(viewer.page, theme);
      await viewer.page.screenshot({ path: `${OUT}/qa-sb1c-viewer-${theme}.png`, fullPage: true });
      await assertAxeClean(viewer.page, `viewer-populated-${theme}`, undefined, true);
    }
  } finally {
    await viewer.ctx.close();
  }
});
