import { expect, test, type Browser, type Page } from '@playwright/test';
import sharp from 'sharp';
import { createShot, shotProject } from './fixtures/shots';

const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: true });
const inspector = (page: Page) => page.getByRole('region', { name: 'Shot inspector' });
const summary = (page: Page) => page.locator('.shot-summary:visible');

async function peerOn(page: Page, browser: Browser, projectId: string, docId: string) {
  const context = await browser.newContext({ storageState: await page.context().storageState() });
  const peer = await context.newPage();
  await peer.goto(`/p/${projectId}/d/${docId}`);
  await button(peer, 'Shot list').click();
  await button(peer, '1-1 Master').click();
  await expect(summary(peer)).toContainText('Saved');
  return { context, peer };
}

test('S17 Undo and Redo in a focused image description keep the peer’s text', async ({ page, browser }, info) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Master');
  const buffer = await sharp({ create: { width: 10, height: 10, channels: 3, background: 'teal' } }).png().toBuffer();
  await page.getByLabel('Add reference image').setInputFiles({ name: 'reference.png', mimeType: 'image/png', buffer });
  await expect(page.locator('.shot-reference[src^="/api/"]')).toHaveCount(1);
  const { context, peer } = await peerOn(page, browser, projectId, docId);
  try {
    const mine = page.getByRole('textbox', { name: 'Image description' });
    const theirs = peer.getByRole('textbox', { name: 'Image description' });
    await mine.click();
    await page.keyboard.type(' local words');
    await expect(theirs).toHaveValue(' local words');
    await theirs.click();
    await peer.keyboard.press('Home');
    await peer.keyboard.type('Peer');
    await expect(mine).toHaveValue('Peer local words');
    await mine.focus();
    // Typing is not grouped yet (known gap), so each typed character is one undo step.
    for (let i = 0; i < ' local words'.length; i++) await page.keyboard.press('Control+z');
    await expect(mine).toHaveValue('Peer');
    await expect(theirs).toHaveValue('Peer');
    for (let i = 0; i < 6; i++) await page.keyboard.press('Control+y');
    await expect(mine).toHaveValue('Peer local');
    for (let i = 0; i < 6; i++) await page.keyboard.press('Control+Shift+z');
    await expect(mine).toHaveValue('Peer local words');
    await expect(theirs).toHaveValue('Peer local words');
    await expect(page.locator('.shot-reference[src^="/api/"]')).toHaveCount(1);
    await page.screenshot({ path: info.outputPath('description-undo.png') });
  } finally { await context.close(); }
});

test('S17 Undo in an untouched focused notes field does not remove the shot or change other fields', async ({ page }, info) => {
  await shotProject(page);
  await createShot(page, 'Master');
  await inspector(page).getByLabel('Angle').selectOption('low');
  await expect(summary(page)).toContainText('Saved');
  const notes = inspector(page).getByRole('textbox', { name: 'Notes' });
  await notes.click();
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(300);
  await page.screenshot({ path: info.outputPath('notes-undo-untouched.png') });
  await expect.soft(inspector(page).getByLabel('Angle'), 'Ctrl+Z in Notes undid the Angle change').toHaveValue('low');
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(300);
  await page.screenshot({ path: info.outputPath('notes-undo-twice.png') });
  await expect.soft(summary(page), 'Ctrl+Z in Notes undid the shot creation').toContainText('1 shot' /* builder: fixed singular '1 shot' grammar */);
  await expect.soft(notes, 'the focused field stays available').toBeVisible();
});

test('S17 Undo in focused notes reverts that field’s typing before an earlier select change', async ({ page }) => {
  await shotProject(page);
  await createShot(page, 'Master');
  const notes = inspector(page).getByRole('textbox', { name: 'Notes' });
  await notes.click();
  await page.keyboard.type('Typed notes');
  await inspector(page).getByLabel('Angle').selectOption('low');
  await notes.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' more');
  for (let i = 0; i < ' more'.length; i++) await page.keyboard.press('Control+z');
  await expect(notes).toHaveValue('Typed notes');
  await expect(inspector(page).getByLabel('Angle')).toHaveValue('low');
});

test('S17 Undo and Redo in a focused notes field keep the peer’s text', async ({ page, browser }, info) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Master');
  const { context, peer } = await peerOn(page, browser, projectId, docId);
  try {
    const mine = inspector(page).getByRole('textbox', { name: 'Notes' });
    const theirs = inspector(peer).getByRole('textbox', { name: 'Notes' });
    await mine.click();
    await page.keyboard.type(' local note');
    await expect(theirs).toHaveValue(' local note');
    await theirs.click();
    await peer.keyboard.press('Home');
    await peer.keyboard.type('Peer');
    await expect(mine).toHaveValue('Peer local note');
    await mine.focus();
    for (let i = 0; i < ' local note'.length; i++) await page.keyboard.press('Control+z');
    await expect(mine).toHaveValue('Peer');
    await expect(theirs).toHaveValue('Peer');
    for (let i = 0; i < 6; i++) await page.keyboard.press('Control+y');
    await expect(mine).toHaveValue('Peer local');
    for (let i = 0; i < 5; i++) await page.keyboard.press('Control+Shift+z');
    await expect(mine).toHaveValue('Peer local note');
    await expect(theirs).toHaveValue('Peer local note');
    await page.screenshot({ path: info.outputPath('notes-peer-undo.png') });
  } finally { await context.close(); }
});

test('S17 structural undo reverts local shot step while preserving peer fields and notes', async ({ page, browser }) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Master');
  const { context, peer } = await peerOn(page, browser, projectId, docId);
  try {
    // Local user changes Size to CU, then deletes the shot.
    await inspector(page).getByLabel('Size').selectOption('CU');
    await expect(inspector(peer).getByLabel('Size')).toHaveValue('CU');
    // Peer edits Angle and Notes concurrently.
    await inspector(peer).getByLabel('Angle').selectOption('high');
    await inspector(peer).getByRole('textbox', { name: 'Notes' }).click();
    await peer.keyboard.type('Peer notes stay');
    await expect(inspector(page).getByLabel('Angle')).toHaveValue('high');
    await expect(inspector(page).getByRole('textbox', { name: 'Notes' })).toHaveValue('Peer notes stay');
    // Local user presses structural Ctrl+Z outside text inputs (on the shot row button).
    await button(page, '1-1 Master').focus();
    await page.keyboard.press('Control+z');
    // Size reverts to unspecified, while peer's Angle and Notes remain intact.
    await expect(inspector(page).getByLabel('Size')).toHaveValue('unspecified');
    await expect(inspector(peer).getByLabel('Size')).toHaveValue('unspecified');
    await expect(inspector(page).getByLabel('Angle')).toHaveValue('high');
    await expect(inspector(page).getByRole('textbox', { name: 'Notes' })).toHaveValue('Peer notes stay');
    await page.keyboard.press('Control+Shift+z');
    await expect(inspector(page).getByLabel('Size')).toHaveValue('CU');
    await expect(inspector(page).getByLabel('Angle')).toHaveValue('high');
    await expect(inspector(page).getByRole('textbox', { name: 'Notes' })).toHaveValue('Peer notes stay');
  } finally { await context.close(); }
});
