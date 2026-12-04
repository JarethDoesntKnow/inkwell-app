import { expect, test } from '@playwright/test';
import { shotProject } from './fixtures/shots';

test.use({ serviceWorkers: 'block' });

test('typing while the keyboard create dialog loads preserves selected script text', async ({ page }) => {
  await shotProject(page);
  const action = page.locator('.pm-script:visible .el').filter({ hasText: 'private action' });
  await action.click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
  const original = 'The camera follows a private action.';
  await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe(original);

  let start!: () => void;
  let release!: () => void;
  const requested = new Promise<void>(resolve => { start = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/assets/AnchorModal-*.js', async route => {
    start();
    await held;
    await route.continue();
  });

  try {
    await page.keyboard.press('Control+p');
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    await expect(palette.getByRole('combobox')).toBeFocused();
    await page.keyboard.type('Create shot from selection');
    await expect(palette.getByRole('option').filter({ hasText: 'Create shot from selection' })).toBeVisible();
    await page.keyboard.press('Enter');
    await requested;
    await page.keyboard.type('Wide');
  } finally { release(); }

  const dialog = page.getByRole('dialog', { name: 'Create shot from selection' });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByText('Saved & synced')).toBeVisible();
  await page.reload();
  await expect(page.locator('.pm-script:visible')).toContainText(original, { timeout: 2000 });
});
