import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { createShot, shotProject } from './fixtures/shots';
import { asAdmin } from './helpers';

test('overlapping coverage, presets, estimates, export, reorder and recovery', async ({ page }) => {
  await shotProject(page);
  await createShot(page, 'Master');
  await page.getByRole('region', { name: 'Shot inspector' }).getByRole('combobox', { name: 'Size', exact: true }).selectOption('WS');
  await page.getByLabel('Estimated minutes').fill('0');
  await page.getByLabel('Estimated minutes').press('Tab');
  await page.getByLabel('Notes', { exact: true }).fill('Keep the door in frame.');
  await page.getByRole('button', { name: 'Go to script' }).click();
  await expect(page.locator('.pm-script:visible .shot-mark')).toHaveCount(1);
  await createShot(page, 'Insert');
  await page.getByRole('button', { name: 'Move earlier' }).press('Enter');
  await expect(page.getByRole('button', { name: '1-1 Insert' })).toBeVisible();
  await expect(page.getByText('2 shots · 0 min · 1 unestimated')).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export CSV (2)' }).click();
  expect((await download).suggestedFilename()).toBe('shots.csv');
  const pdf = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export PDF (2)' }).click();
  expect((await pdf).suggestedFilename()).toBe('shots.pdf');
  await page.getByRole('button', { name: 'Delete shot' }).click();
  await expect(page.getByRole('heading', { name: 'Removed from script' })).toBeVisible();
  await page.getByRole('button', { name: 'Restore shot' }).click();
  await expect(page.getByRole('heading', { name: 'Removed from script' })).toHaveCount(0);
  await expect(page.getByText('2 shots · 0 min · 1 unestimated')).toBeVisible();
});

test('cross-scene selections leave no shot records', async ({ page }) => {
  await shotProject(page);
  const editor = page.locator('.pm-script:visible');
  await editor.focus();
  await page.keyboard.press('Control+Home');
  await page.keyboard.press('Control+Shift+End');
  await page.getByRole('button', { name: 'Create shot from selection', exact: true }).click();
  await expect(page.getByText('Create separate shots for each scene.')).toBeVisible();
  await page.getByRole('button', { name: 'Shot list', exact: true }).click();
  await expect(page.getByText('0 shots · 0 min · 0 unestimated')).toBeVisible();
});

test('keyboard-reachable inspector and mobile contrast', async ({ page }) => {
  await shotProject(page);
  await createShot(page, 'Coverage');
  for (const width of [1400, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const results = await new AxeBuilder({ page }).include('.shot-list').analyze();
    expect(results.violations.map(violation => violation.id)).toEqual([]);
  }
});

test('script edits flag the same shot and split inspectors keep notes live', async ({ page }) => {
  await shotProject(page);
  await createShot(page, 'Tracking');
  await page.getByRole('button', { name: 'Go to script' }).click();
  await expect(page.locator('.pm-script:visible .shot-mark')).toContainText('private action');
  // builder: Wait for revealLine to focus the script editor and release the SC15 lazy-load input lock before typing.
  await expect(page.locator('.pm-script[contenteditable="true"]:not([inert]):visible')).toBeFocused();
  await page.keyboard.type('The camera waits by the door.');
  await expect(page.locator('.pm-script:visible .shot-mark')).toContainText('waits by the door');
  await page.getByRole('button', { name: 'Shot list', exact: true }).click();
  await expect(page.getByText('line edited', { exact: false }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Mark reviewed' }).click();
  await expect(page.getByText('line edited', { exact: false })).toHaveCount(0);
  await page.getByRole('button', { name: 'Split right' }).click();
  const notes = page.locator('.shot-inspector:visible').getByRole('textbox', { name: 'Notes', exact: true });
  await expect(notes).toHaveCount(2);
  await notes.nth(0).fill('Hold');
  await expect(notes.nth(1)).toHaveValue('Hold');
  await notes.nth(1).press('End');
  await page.keyboard.type(' for two beats');
  await expect(notes.nth(0)).toHaveValue('Hold for two beats');
  await page.getByRole('button', { name: 'Close inspector' }).last().click();
  await expect(notes).toHaveCount(1);
  await expect(notes.first()).toHaveValue('Hold for two beats');
});

test('independent shot fields and notes merge between two browser connections', async ({ page, browser, context }) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Track');
  await expect(page.getByRole('status').filter({ hasText: 'unestimated' })).toContainText('Saved');
  const second = await browser.newContext();
  try {
    const peer = await second.newPage();
    await asAdmin(peer);
    await peer.goto('/p/' + projectId + '/d/' + docId);
    await peer.getByRole('button', { name: 'Shot list', exact: true }).click();
    await peer.getByRole('button', { name: '1-1 Track' }).click();
    const firstNotes = page.getByRole('textbox', { name: 'Notes', exact: true });
    const secondNotes = peer.getByRole('textbox', { name: 'Notes', exact: true });
    await firstNotes.fill('Start End');
    await expect(secondNotes).toHaveValue('Start End');
    await context.setOffline(true);
    try {
      const size = page.getByRole('region', { name: 'Shot inspector' }).getByRole('combobox', { name: 'Size' });
      await size.selectOption('CU');
      await firstNotes.press('Home');
      await page.keyboard.type('Local ');
      await peer.getByRole('combobox', { name: 'Angle', exact: true }).selectOption('overhead');
      await secondNotes.press('End');
      await peer.keyboard.type(' Remote');
    } finally { await context.setOffline(false); }
    await expect(firstNotes).toHaveValue('Local Start End Remote', { timeout: 25000 });
    await expect(secondNotes).toHaveValue('Local Start End Remote');
    await expect(page.getByRole('combobox', { name: 'Angle', exact: true })).toHaveValue('overhead');
    await expect(peer.getByRole('region', { name: 'Shot inspector' }).getByRole('combobox', { name: 'Size' })).toHaveValue('CU');
  } finally {
    await second.close();
  }
});
