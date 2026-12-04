import { expect, test } from '@playwright/test';
import { createShot, shotProject } from './fixtures/shots';

test('the Files context menu returns focus safely when its confirmation closes over Storyboard', async ({ page }, info) => {
  await shotProject(page);
  await createShot(page, 'Menu shot');
  await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
  await expect(page.locator('.sb-view:visible')).toBeVisible();
  for (const split of [false, true]) {
    await page.setViewportSize({ width: 1400, height: 900 });
    if (split) {
      await page.getByRole('button', { name: 'Split right' }).click();
      await page.locator('.leaf').first().getByRole('tab', { name: 'Coverage', exact: true }).click();
      await page.locator('.leaf').last().getByRole('tab', { name: /Storyboard/ }).click();
    }
    for (const width of [1400, 390]) {
      await page.setViewportSize({ width, height: 900 });
      const file = page.getByRole('tree', { name: 'Project files' }).getByRole('treeitem').filter({ hasText: 'Coverage' }).last();
      // builder: At ≤760px the app closes the sidebars from a matchMedia change event shortly after the resize,
      // so a one-time visibility check can race it. Retry until the Files tree is reliably visible.
      await expect(async () => {
        if (!(await file.isVisible())) await page.getByRole('button', { name: 'Toggle left sidebar' }).click();
        await expect(file).toBeVisible({ timeout: 1000 });
      }).toPass({ timeout: 15_000 });
      await file.focus();
      await page.keyboard.press('Shift+F10');
      await expect(page.getByRole('menu').getByRole('button', { name: 'Open', exact: true })).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(file).toBeFocused();
      await file.click({ button: 'right' });
      await page.getByRole('menu').getByRole('button', { name: 'Delete', exact: true }).click();
      const confirm = page.getByRole('dialog', { name: /Delete.*Coverage/ });
      await expect(confirm).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(confirm).toHaveCount(0);
      if (split && width === 390) await page.screenshot({ path: info.outputPath('split-menu-dismissed.png') });
      const focus = await page.evaluate(() => ({
        body: document.activeElement === document.body,
        script: !!document.activeElement?.closest('.pm-script'),
      }));
      expect.soft(focus, `${split}/${width}`).toEqual({ body: false, script: false });
    }
  }
});
