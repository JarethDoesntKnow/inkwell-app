import { expect, test } from '@playwright/test';
import { createShot, shotProject } from './fixtures/shots';

test('Storyboard and Shot list undo follow the active script across two scripts of one project', async ({ page }) => {
  const { projectId } = await shotProject(page);
  const imported = await page.request.post(`/api/projects/${projectId}/import`, { multipart: {
    file: { name: 'Second.fountain', mimeType: 'text/plain', buffer: Buffer.from('INT. STUDIO - DAY\n\nA lamp goes out.') },
  } });
  expect(imported.ok()).toBeTruthy();
  await page.reload();
  await createShot(page, 'First shot');
  const openBoard = () => page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
  const board = page.locator('.sb-view:visible');
  const frames = board.locator('.sb-group .sb-card');
  const addFrame = () => board.getByRole('button', { name: 'Add blank frame' }).press('Enter');
  const tabs = page.getByRole('tablist', { name: 'Open documents' });
  await openBoard();
  await addFrame();
  await expect(frames).toHaveCount(1);
  const firstBoard = tabs.getByRole('tab', { name: /Storyboard/ }).first();
  const secondFile = page.getByRole('treeitem').filter({ hasText: 'Second' });
  if (!(await secondFile.isVisible())) await page.keyboard.press('Control+\\');
  await secondFile.click();
  await createShot(page, 'Second shot', 'A lamp goes out');
  const secondShots = tabs.getByRole('tab', { name: /Shot list/ }).last();
  await openBoard();
  await addFrame();
  await addFrame();
  await expect(frames).toHaveCount(2);
  const secondBoard = tabs.getByRole('tab', { name: /Storyboard/ }).last();

  await firstBoard.click();
  await page.keyboard.press('Control+z');
  await expect(frames).toHaveCount(0);
  await secondBoard.click();
  await expect(frames).toHaveCount(2);
  await page.keyboard.press('Control+z');
  await expect(frames).toHaveCount(1);
  await firstBoard.click();
  await page.keyboard.press('Control+Shift+z');
  await expect(frames).toHaveCount(1);

  await tabs.getByRole('tab', { name: /Shot list/ }).first().click();
  await expect(page.getByRole('region', { name: 'Shot inspector' }).getByLabel('Title')).toHaveValue('First shot');
  await page.keyboard.press('Control+z');
  await expect(page.getByRole('region', { name: 'Shot inspector' }).getByLabel('Title')).toHaveCount(0);
  await secondShots.click();
  await expect(page.getByRole('region', { name: 'Shot inspector' }).getByLabel('Title')).toHaveValue('Second shot');
  await tabs.getByRole('tab', { name: /Shot list/ }).first().click();
  await page.keyboard.press('Control+Shift+z');
  await expect(page.getByRole('region', { name: 'Shot inspector' }).getByLabel('Title')).toHaveValue('First shot');
});
