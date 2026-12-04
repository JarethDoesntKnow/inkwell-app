import { expect, test } from '@playwright/test';
import { createShot, shotProject } from './fixtures/shots';

test('Files confirmation and frame Preview return focus at desktop and 390px', async ({ page }, info) => {
  test.setTimeout(90_000);
  await shotProject(page);
  await createShot(page, 'Focus coverage');
  await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
  await page.locator('.leaf').getByRole('button', { name: 'Add blank frame' }).click();

  for (const split of [false, true]) {
    await page.setViewportSize({ width: 1400, height: 900 });
    if (split) {
      await page.getByRole('button', { name: 'Split right' }).click();
      await page.locator('.leaf').first().getByRole('tab', { name: 'Coverage', exact: true }).click();
      await page.locator('.leaf').last().getByRole('tab', { name: /Storyboard/ }).click();
    }
    const pane = page.locator('.leaf').last();
    for (const width of [1400, 390]) {
      await page.setViewportSize({ width, height: 900 });
      for (const target of [pane.getByRole('tab', { name: /Storyboard/ }), pane.locator('.sb-card')]) {
        await target.click({ button: 'right' });
        await expect(page.getByRole('menu')).toHaveCount(0);
        await expect(page.getByRole('dialog')).toHaveCount(0);
      }
      const previewButton = pane.locator('.sb-card').getByRole('button', { name: 'Preview' });
      await previewButton.press('Enter');
      const preview = page.getByRole('dialog', { name: /Preview/ });
      await expect(preview).toHaveAttribute('aria-modal', 'true');
      const script = page.locator('.pm-script:visible');
      const before = split ? await script.innerText() : '';
      await page.keyboard.type('DO NOT TYPE INTO SCRIPT');
      for (const key of ['Tab', 'Tab', 'Shift+Tab', 'Shift+Tab']) {
        await page.keyboard.press(key);
        await expect(preview.locator(':focus')).toHaveCount(1);
      }
      await page.keyboard.press('Escape');
      await expect(previewButton).toBeFocused();
      if (split) expect(await script.innerText()).toBe(before);
      const file = page.getByRole('tree', { name: 'Project files' }).getByRole('treeitem').filter({ hasText: 'Coverage' }).last();
      if (!(await file.isVisible())) await page.getByRole('button', { name: 'Toggle left sidebar' }).click();
      await file.click({ button: 'right' });
      await page.getByRole('menu').getByRole('button', { name: 'Delete', exact: true }).click();
      const confirmation = page.getByRole('dialog', { name: /Delete.*Coverage/ });
      await expect(confirmation).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(confirmation).toHaveCount(0);
      await expect.poll(async () => await file.evaluate(el => document.activeElement === el ||
        document.activeElement === document.querySelector('.active-leaf'))).toBe(true);
      await expect(page.locator('.pm-script:focus')).toHaveCount(0);
      await page.screenshot({ path: info.outputPath(`files-${split ? 'split' : 'single'}-${width}.png`) });
    }
  }
});

test('keyboard focus activates the pane containing the focused Storyboard control', async ({ page }, info) => {
  await shotProject(page);
  await createShot(page, 'Keyboard coverage');
  await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
  await page.getByRole('button', { name: 'Split right' }).click();
  const left = page.locator('.leaf').first();
  const right = page.locator('.leaf').last();
  await left.getByRole('tab', { name: /Shot list/ }).click();
  const rightTab = right.getByRole('tab', { name: /Storyboard/ });
  await rightTab.focus();
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByRole('separator', { name: 'Resize panes' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(left.locator(':focus')).toHaveCount(1);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(rightTab).toBeFocused();
  const exportButton = right.getByRole('button', { name: 'Export PDF', exact: true });
  for (let i = 0; i < 20 && !(await exportButton.evaluate(el => el === document.activeElement)); i++) {
    await page.keyboard.press('Tab');
  }
  await expect(exportButton).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Export storyboard PDF' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(exportButton).toBeFocused();
  await page.screenshot({ path: info.outputPath('keyboard-pane.png') });
  await page.keyboard.press('Control+p');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await expect(palette.getByRole('combobox')).toBeFocused();
  await page.keyboard.type('Export storyboard PDF');
  await expect(palette.getByRole('option', { name: /Export storyboard PDF/ })).toBeVisible({ timeout: 1500 });
});

test('graph context menu opens a titled frame tab at desktop and 390px, single and split', async ({ page }, info) => {
  test.setTimeout(90_000);
  await shotProject(page);
  await createShot(page, 'Graph coverage');
  await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
  await page.locator('.leaf').getByRole('button', { name: 'Add blank frame' }).click();
  await page.getByLabel('Caption', { exact: true }).fill('Title from frame caption');
  for (const split of [false, true]) {
    await page.setViewportSize({ width: 1400, height: 900 });
    const boardTab = page.locator('.leaf').first().getByRole('tab', { name: /Storyboard/ });
    await boardTab.click();
    if (split) {
      await page.getByRole('button', { name: 'Split right' }).click();
      await page.locator('.leaf').first().getByRole('tab', { name: 'Coverage', exact: true }).click();
      await page.locator('.leaf').last().getByRole('tab', { name: /Storyboard/ }).click();
    }
    await page.getByRole('button', { name: 'Graph view', exact: true }).click();
    const settings = page.getByRole('button', { name: 'Graph settings', exact: true });
    await settings.click();
    await page.locator('.graph-panel:visible').getByLabel('Frames', { exact: true }).check();
    await settings.click();
    const pane = page.locator('.leaf').last();
    for (const width of [1400, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await pane.getByRole('tab', { name: /Graph/ }).press('Enter');
      const frame = pane.locator('g[data-node-id^="storyboard-frame:"]').filter({ hasText: 'Title from frame caption' });
      await frame.press('Shift+F10');
      const menu = pane.getByRole('menu');
      await expect(menu).toBeVisible();
      const open = pane.getByRole('menuitem', { name: 'Open storyboard-frame' });
      await open.focus();
      await page.keyboard.press('Escape');
      if (split && width === 390) await page.screenshot({ path: info.outputPath('graph-menu-after-escape.png') });
      await expect.soft(menu, `Escape dismisses graph menu at ${split}/${width}`).toHaveCount(0, { timeout: 750 });
      await frame.press('Shift+F10');
      await pane.getByRole('menuitem', { name: 'Open storyboard-frame' }).press('Enter');
      await expect(pane.getByRole('tab', { name: 'Title from frame caption' })).toHaveAttribute('aria-selected', 'true');
      await expect(pane.getByRole('region', { name: 'Frame details' })).toContainText('Title from frame caption');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(page.locator('.pm-script:focus')).toHaveCount(0);
      await pane.getByRole('tab', { name: 'Title from frame caption' }).press('Delete');
    }
    await pane.getByRole('tab', { name: /Graph/ }).press('Delete');
  }
});

test('primary mobile Storyboard actions have 44px touch targets', async ({ page }, info) => {
  await shotProject(page);
  await createShot(page, 'Touch coverage');
  await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
  await page.setViewportSize({ width: 390, height: 900 });
  const board = page.locator('.leaf .sb-view:visible');
  const labels = ['Add blank frame', 'Export PDF'];
  for (const label of labels) await expect(board.getByRole('button', { name: label, exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('mobile-primary-actions.png') });
  for (const label of labels) {
    const bounds = await board.getByRole('button', { name: label, exact: true }).boundingBox();
    expect.soft(bounds?.height, label).toBeGreaterThanOrEqual(44);
  }
});

test('at 390px the frame grid is single-column and Inspect reveals the inspector', async ({ page }, info) => {
  await shotProject(page);
  await createShot(page, 'Inspector coverage');
  await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
  const board = page.locator('.leaf .sb-view:visible');
  for (let i = 0; i < 6; i++) {
    await board.getByRole('button', { name: 'Add blank frame' }).click();
  }
  await board.getByRole('button', { name: 'Close inspector' }).click();
  await page.setViewportSize({ width: 390, height: 900 });
  const cards = board.locator('.sb-group .sb-card');
  const inspect = cards.first().getByRole('button', { name: 'Inspect' });
  await inspect.scrollIntoViewIfNeeded();
  await inspect.press('Enter');
  const inspector = board.getByRole('region', { name: 'Frame inspector' });
  await expect(inspector).toBeVisible();
  await page.screenshot({ path: info.outputPath('mobile-inspector.png') });
  expect.soft((await cards.nth(0).boundingBox())?.x, 'frame cards share one column').toBe((await cards.nth(1).boundingBox())?.x);
  await expect(inspector.getByRole('heading')).toBeInViewport({ timeout: 1500 });
});
