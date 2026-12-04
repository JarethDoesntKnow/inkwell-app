import { expect, test, type Page } from '@playwright/test';
import { asAdmin, newUserContext } from './helpers';

const SCRIPT = [
  '# ACT ONE',
  '',
  '= a synopsis line',
  '',
  '[[a note]]',
  '',
  'INT. ATTIC - DAY',
  '',
  'Maya reads the clean draft.',
  '',
  'EXT. ROOFTOP - NIGHT',
  '',
  'Rain taps the skylight.',
  '',
].join('\n');

const editor = (page: Page) => page.locator('.pm-script:visible');
const toggleBtn = (page: Page) => page.getByRole('button', { name: 'Synopses', exact: true });

async function openScript(page: Page, text = SCRIPT, readyText = 'Maya reads the clean draft.') {
  await asAdmin(page);
  await page.request.patch('/api/me', { data: { prefs: { showNotes: true, pageView: true } } });
  const { project } = await (await page.request.post('/api/projects', { data: { name: `Synopsis toggle ${Date.now()}` } })).json();
  const { document } = await (await page.request.post(`/api/projects/${project.id}/import`, {
    multipart: { file: { name: 'Pilot.fountain', mimeType: 'text/plain', buffer: Buffer.from(text) } },
  })).json();
  const url = `/p/${project.id}/d/${document.id}`;
  await page.goto(url);
  await expect(editor(page)).toContainText(readyText);
  return { pid: project.id as string, docId: document.id as string, url };
}

test('one click hides synopsis, note and non-printing section without gaps, caret stays safe, and second click restores them', async ({ page }) => {
  await openScript(page);
  const btn = toggleBtn(page);
  await expect(btn).toBeVisible();
  await expect(btn).toHaveAttribute('aria-pressed', 'true');
  await expect(btn).toHaveAttribute('data-tooltip', 'Show or hide synopses, notes and sections for a clean read-through');

  const section = editor(page).locator('.el-section');
  const synopsis = editor(page).locator('.el-synopsis');
  const note = editor(page).locator('.el-note');
  const firstScene = editor(page).locator('.el-scene').first();

  await expect(section).toBeVisible();
  await expect(synopsis).toBeVisible();
  await expect(note).toBeVisible();

  // Put the caret inside the synopsis line before hiding it.
  await synopsis.click();
  await btn.click();

  await expect(btn).toHaveAttribute('aria-pressed', 'false');
  await expect(section).toBeHidden();
  await expect(synopsis).toBeHidden();
  await expect(note).toBeHidden();
  await expect(firstScene).toBeVisible();
  await expect(editor(page).locator('.el-scene').nth(1)).toBeVisible();

  // No blank margin gap above the first printed line on page 1.
  expect(await firstScene.evaluate((el) => parseFloat(getComputedStyle(el).marginTop))).toBe(0);

  // Typing after hiding must go into a visible line without losing or corrupting the hidden synopsis.
  await page.keyboard.type('OPENING ');
  await expect(firstScene).toContainText('OPENING');

  // Second click brings them back intact.
  await btn.click();
  await expect(btn).toHaveAttribute('aria-pressed', 'true');
  await expect(section).toBeVisible();
  await expect(synopsis).toBeVisible();
  await expect(synopsis).toHaveText('a synopsis line');
  await expect(note).toBeVisible();
});

test('the preference persists after a reload', async ({ page }) => {
  await openScript(page);
  const btn = toggleBtn(page);
  const patch = page.waitForResponse((res) => res.url().includes('/api/me') && res.request().method() === 'PATCH');
  await btn.click();
  await patch;
  await expect(btn).toHaveAttribute('aria-pressed', 'false');
  await expect(editor(page).locator('.el-synopsis')).toBeHidden();

  await page.reload();
  await expect(editor(page)).toContainText('Maya reads the clean draft.');
  await expect(btn).toHaveAttribute('aria-pressed', 'false');
  await expect(editor(page).locator('.el-section')).toBeHidden();
  await expect(editor(page).locator('.el-synopsis')).toBeHidden();
  await expect(editor(page).locator('.el-note')).toBeHidden();
});

test('the palette command, Settings toggle and toolbar button stay in sync', async ({ page }) => {
  await openScript(page);
  const btn = toggleBtn(page);
  await expect(btn).toHaveAttribute('aria-pressed', 'true');

  // Toggle off via command palette.
  await page.keyboard.press('Control+p');
  await page.keyboard.type('Toggle synopses, notes & sections');
  await page.keyboard.press('Enter');
  await expect(btn).toHaveAttribute('aria-pressed', 'false');
  await expect(editor(page).locator('.el-synopsis')).toBeHidden();
  await expect(editor(page).locator('.el-section')).toBeHidden();

  // Toggle back on via toolbar button.
  await btn.click();
  await expect(btn).toHaveAttribute('aria-pressed', 'true');
  await expect(editor(page).locator('.el-synopsis')).toBeVisible();

  // Check Settings label and sync.
  await page.keyboard.press('Control+,');
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Editor' }).click();
  const row = dialog.locator('.setting').filter({ hasText: 'Show synopses, notes & sections' });
  const toggle = row.locator('input[type="checkbox"]');
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await page.keyboard.press('Escape');
  await expect(btn).toHaveAttribute('aria-pressed', 'false');
  await expect(editor(page).locator('.el-synopsis')).toBeHidden();
});

test('in a TV single-camera script, the printed act heading stays visible while the synopsis and note hide', async ({ page }) => {
  await openScript(page);
  await page.getByRole('button', { name: /Script format:/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Document format' });
  await dialog.locator('label.field', { hasText: 'Template' }).locator('select').selectOption('singlecam');
  await page.keyboard.press('Escape');
  await expect(page.locator('.page-sheet.tpl-singlecam')).toBeVisible();

  await toggleBtn(page).click();
  await expect(toggleBtn(page)).toHaveAttribute('aria-pressed', 'false');
  await expect(editor(page).locator('.el-section')).toBeVisible();
  await expect(editor(page).locator('.el-section')).toContainText('ACT ONE');
  await expect(editor(page).locator('.el-synopsis')).toBeHidden();
  await expect(editor(page).locator('.el-note')).toBeHidden();
});

test('the page count shown in the status bar does not change when toggling', async ({ page }) => {
  const filler = Array.from({ length: 28 }, (_, i) => [
    `INT. HALLWAY ${i + 1} - DAY`,
    '',
    `= Synopsis for scene ${i + 1} that should not affect page count.`,
    '',
    `[[Note for scene ${i + 1} that should not affect page count.]]`,
    '',
    `Maya walks past door ${i + 1} carrying a stack of revised pages.`,
    '',
  ].join('\n')).join('\n');
  await openScript(page, '# ACT ONE\n\n' + filler, 'Maya walks past door 1');

  const pageItem = page.locator('.statusbar .item[aria-label^="Page "]');
  await expect(pageItem).toContainText(/Page \d+ \/ [2-9]\d*/);
  const beforeLabel = await pageItem.getAttribute('aria-label');
  const beforeText = await pageItem.textContent();

  await toggleBtn(page).click();
  await expect(editor(page).locator('.el-synopsis').first()).toBeHidden();
  await expect(pageItem).toHaveText(beforeText!);
  expect(await pageItem.getAttribute('aria-label')).toBe(beforeLabel);

  await toggleBtn(page).click();
  await expect(editor(page).locator('.el-synopsis').first()).toBeVisible();
  await expect(pageItem).toHaveText(beforeText!);
});

test('a view-only collaborator can toggle synopses, notes and sections', async ({ page, browser }) => {
  const { pid, url } = await openScript(page);
  const invite = await (await page.request.post(`/api/projects/${pid}/invites`, { data: { role: 'viewer' } })).json();
  const viewer = await newUserContext(browser, 'Read-only reader', `synopsis-viewer-${Date.now()}@example.com`);
  try {
    expect((await viewer.page.request.post(`/api/invites/${invite.token}/accept`)).ok()).toBe(true);
    await viewer.page.goto(url);
    await expect(viewer.page.locator('.readonly-banner')).toBeVisible();
    await expect(editor(viewer.page)).toContainText('Maya reads the clean draft.');

    const btn = toggleBtn(viewer.page);
    await expect(btn).toBeVisible();
    await expect(btn).toBeEnabled();
    await expect(btn).toHaveAttribute('aria-pressed', 'true');

    await btn.click();
    await expect(btn).toHaveAttribute('aria-pressed', 'false');
    await expect(editor(viewer.page).locator('.el-section')).toBeHidden();
    await expect(editor(viewer.page).locator('.el-synopsis')).toBeHidden();
    await expect(editor(viewer.page).locator('.el-note')).toBeHidden();

    await btn.click();
    await expect(btn).toHaveAttribute('aria-pressed', 'true');
    await expect(editor(viewer.page).locator('.el-synopsis')).toBeVisible();
  } finally {
    await viewer.ctx.close();
  }
});

test('the toggle button fits at 390px with no horizontal overflow', async ({ page, browser }, testInfo) => {
  const { url } = await openScript(page);
  const phone = await browser.newContext({
    storageState: await page.context().storageState(),
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  try {
    const p = await phone.newPage();
    await p.goto(url);
    await expect(editor(p)).toContainText('Maya reads the clean draft.');

    const btn = toggleBtn(p);
    await expect(btn).toBeVisible();
    const box = await btn.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
    expect(box!.width).toBeGreaterThanOrEqual(44);
    expect(box!.height).toBeGreaterThanOrEqual(44);
    expect(await p.evaluate(() => document.documentElement.scrollWidth)).toBe(390);

    await p.screenshot({ path: testInfo.outputPath('phone-synopsis-toggle.png') });
    await btn.tap();
    await expect(btn).toHaveAttribute('aria-pressed', 'false');
    await expect(editor(p).locator('.el-section')).toBeHidden();
    await expect(editor(p).locator('.el-synopsis')).toBeHidden();
    await expect(editor(p).locator('.el-note')).toBeHidden();
  } finally {
    await phone.close();
  }
});
