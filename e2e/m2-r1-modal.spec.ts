import { expect, test } from '@playwright/test';
import { shotProject } from './fixtures/shots';

test.use({ serviceWorkers: 'block' });

test('a held Export dialog owns focus and blocks screenplay keyboard commands', async ({ page }) => {
  await shotProject(page);
  const script = page.locator('.pm-script:visible');
  await script.locator('.el').filter({ hasText: 'private action' }).click();
  await page.keyboard.press('End');
  await page.keyboard.insertText(' Keep this.');
  await expect(script).toContainText('Keep this.');
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/assets/Export-*.js', async route => {
    await hold;
    await route.continue();
  });
  try {
    await page.keyboard.press('Control+Alt+e');
    const loading = page.getByRole('dialog', { name: 'Loading module' });
    await expect(loading).toBeFocused();
    await page.keyboard.press('Control+z');
    await page.keyboard.type('Never in the script');
    await expect(script).toContainText('Keep this.');
    await expect(script).not.toContainText('Never in the script');
  } finally {
    release();
  }
  await expect(page.getByRole('dialog', { name: 'Export', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(script).toBeFocused();
  await expect(script).toContainText('Keep this.');
});
