import { expect, test } from '@playwright/test';
import { createShot, shotProject } from './fixtures/shots';

test('invalid saved Storyboard and Shot List payloads reopen with default selections', async ({ page }) => {
  const { projectId } = await shotProject(page);
  await createShot(page, 'Persisted shot');
  await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Coverage storyboard', exact: true })).toBeVisible();

  const corrupted = await page.evaluate(project => {
    const key = 'inkwell:layout:' + project;
    const layout = JSON.parse(localStorage.getItem(key)!);
    let count = 0;
    function corrupt(node: typeof layout) {
      if (node.type === 'split') {
        node.children.forEach(corrupt);
        return;
      }
      for (const tab of node.tabs) {
        if (tab.kind === 'storyboard.view' || tab.kind === 'shot-list.view') {
          tab.payload = { ...tab.payload, shotId: 123, frameId: {} };
          count++;
        }
      }
    }
    corrupt(layout);
    localStorage.setItem(key, JSON.stringify(layout));
    return count;
  }, projectId);
  expect(corrupted).toBe(2);
  await page.reload();

  const workspace = page.getByRole('main', { name: 'Workspace' });
  await workspace.getByRole('tab', { name: /^Storyboard/ }).click();
  await expect(page.getByRole('heading', { name: 'Coverage storyboard', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Frame inspector' })).toHaveCount(0);
  await workspace.getByRole('tab', { name: /^Shot list/i }).click();
  await expect(page.getByRole('heading', { name: 'Shot list', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Shot inspector' })).toHaveCount(0);
});
