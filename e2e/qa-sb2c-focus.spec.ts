import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { createShot, shotProject } from './fixtures/shots';

test.use({ serviceWorkers: 'block' });

async function choose(page: Page, command: string) {
  await page.keyboard.press('Control+p');
  const query = page.getByRole('dialog', { name: 'Command palette' }).getByRole('combobox');
  await expect(query).toBeFocused();
  await page.keyboard.type(command);
  await expect(page.getByRole('option', { name: new RegExp(command, 'i') }).first()).toBeVisible();
  await page.keyboard.press('Enter');
}

test('keyboard modal focus and Recovery at both widths with Script beside Storyboard', async ({ page }, info) => {
  test.setTimeout(120_000);
  await shotProject(page);
  await createShot(page, 'Focus Alpha');
  await page.getByRole('button', { name: 'Open script' }).click();
  await createShot(page, 'Focus Beta', 'car leaves');
  await choose(page, 'Open storyboard');
  const alpha = page.locator('.sb-group').filter({ hasText: 'Focus Alpha' });
  await alpha.getByRole('button', { name: 'Add blank frame' }).press('Enter');

  await page.keyboard.press('Control+,');
  const settings = page.getByRole('dialog');
  await settings.getByRole('button', { name: 'Hotkeys' }).click();
  for (const [command, key] of [['Export storyboard PDF', 'E'], ['Move frame to shot', 'M'], ['Manage storyboard share links', 'L']]) {
    await settings.getByLabel('Filter hotkeys').fill(command);
    const binding = settings.locator('.setting').filter({ hasText: command }).locator('button.hotkey-btn');
    await binding.click();
    await page.keyboard.press('Alt+Shift+' + key);
    await expect(binding).toHaveText(new RegExp('Alt\\+Shift\\+' + key, 'i'));
  }
  await page.keyboard.press('Escape');

  for (const split of [false, true]) {
    await page.setViewportSize({ width: 1400, height: 900 });
    if (split) {
      await page.getByRole('button', { name: 'Split right' }).click();
      await page.locator('.leaf').first().getByRole('tab', { name: 'Coverage', exact: true }).click();
      await expect(page.locator('.leaf').first().locator('.pm-script')).toBeVisible();
      await page.locator('.leaf').last().getByRole('tab', { name: /Storyboard/ }).click();
    }
    const board = page.locator('.leaf').last().locator('.sb-view:visible');
    const inspector = board.locator('.sb-inspector');
    for (const width of [1400, 390]) {
      await page.setViewportSize({ width, height: 900 });
      for (const [button, title, command, key] of [
        ['Export PDF', /Export storyboard PDF/, 'Export storyboard PDF', 'E'],
        ['Move to shot', /Move frame to shot/, 'Move frame to shot', 'M'],
        ['Manage share links', /^Share:/, 'Manage storyboard share links', 'L'],
        ['Preview', /Preview/, '', ''],
      ]) {
        const opener = button === 'Preview' ? inspector.getByRole('button', { name: 'Preview', exact: true }) : board.getByRole('button', { name: button as string, exact: true });
        for (const channel of command ? ['button', 'palette', 'hotkey'] : ['button']) {
          await opener.focus();
          if (channel === 'button') await page.keyboard.press('Enter');
          if (channel === 'palette') await choose(page, command as string);
          if (channel === 'hotkey') await page.keyboard.press('Alt+Shift+' + key);
          const modal = page.getByRole('dialog', { name: title as RegExp });
          await expect(modal).toBeVisible();
          await page.keyboard.press('Tab');
          await expect(modal.locator(':focus')).toHaveCount(1);
          if (split && width === 390 && channel === 'hotkey' && key === 'E') {
            await page.screenshot({ path: info.outputPath('split-390-hotkey-pdf.png') });
          }
          await page.keyboard.press('Escape');
          await expect(modal).toHaveCount(0);
          await expect.soft(opener, `${split}/${width}/${channel}/${button}`).toBeFocused({ timeout: 1200 });
          await expect(page.locator('.pm-script:focus')).toHaveCount(0);
        }
      }

      await inspector.getByRole('button', { name: 'Delete frame' }).press('Enter');
      const recovery = board.locator('.sb-recovery');
      await recovery.getByRole('button', { name: 'Restore frame' }).press('Enter');
      await expect(recovery).toHaveCount(0);
      await expect(board.locator('.sb-card button:focus')).toHaveText('Inspect');
      await inspector.getByRole('button', { name: 'Delete frame' }).press('Enter');
      await recovery.getByRole('button', { name: 'Move to shot' }).press('Enter');
      const move = page.getByRole('dialog', { name: 'Move frame to shot' });
      await expect(move.locator('input[type=radio]:checked')).toHaveCount(1);
      await move.getByRole('button', { name: 'Move frame' }).press('Enter');
      await expect(recovery).toHaveCount(0);
      await expect(board.locator('.sb-card button:focus')).toHaveText('Inspect');
    }
  }
});

test('Storyboard tab and read-only sidebar have unique landmarks in both themes', async ({ page }, info) => {
  await shotProject(page);
  await createShot(page, 'Landmark shot');
  await choose(page, 'Open storyboard');
  await page.locator('.leaf .sb-view:visible').getByRole('button', { name: 'Add blank frame' }).press('Enter');
  const tabs = page.getByRole('tablist', { name: 'Right sidebar views' });
  if (!(await tabs.isVisible())) await page.keyboard.press('Control+Shift+\\');
  await tabs.getByRole('tab', { name: 'Storyboard' }).press('Enter');
  const sidebar = page.locator('aside.sidebar.right .sb-view');
  await expect(sidebar).toBeVisible();
  await expect(sidebar.getByRole('button', { name: 'Add blank frame' })).toHaveCount(0);
  await sidebar.getByRole('button', { name: 'Inspect' }).press('Enter');
  await expect(page.getByRole('region', { name: 'Storyboard', exact: true })).toHaveCount(1);
  await expect(page.getByRole('region', { name: 'Storyboard (sidebar)', exact: true })).toHaveCount(1);
  await expect(page.getByRole('region', { name: 'Frame inspector (sidebar)', exact: true })).toHaveCount(1);
  for (const theme of ['light', 'dark']) {
    if (await page.locator('html').getAttribute('data-theme') !== theme) await choose(page, 'Toggle light/dark theme');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await page.screenshot({ path: info.outputPath(`sidebar-${theme}.png`) });
    const result = await new AxeBuilder({ page }).analyze();
    expect.soft(result.violations.map(v => v.id), theme).toEqual([]);
  }
});
