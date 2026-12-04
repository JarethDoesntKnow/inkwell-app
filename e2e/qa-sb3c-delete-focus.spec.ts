import { expect, test } from '@playwright/test';
import { createShot, shotProject } from './fixtures/shots';

test('confirming Files menu deletion restores focus to the surviving active Storyboard pane', async ({ page }, info) => {
  const { projectId } = await shotProject(page);
  const imported = await page.request.post('/api/projects/' + projectId + '/import', { multipart: {
    file: { name: 'Disposable.fountain', mimeType: 'text/plain', buffer: Buffer.from('INT. SPARE ROOM - DAY\n\nA chair.') },
  } });
  expect(imported.ok()).toBeTruthy();
  const { document } = await imported.json();
  await page.reload();
  await createShot(page, 'Surviving shot');
  await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
  await page.getByRole('button', { name: 'Split right' }).click();
  await page.locator('.leaf').first().getByRole('tab', { name: 'Coverage', exact: true }).click();
  const boardTab = page.locator('.leaf').last().getByRole('tab', { name: /Storyboard/ });
  await boardTab.click();
  const projectUrl = page.url();
  const file = page.getByRole('treeitem').filter({ hasText: 'Disposable' });
  await file.click({ button: 'right' });
  await page.getByRole('menu').getByRole('button', { name: 'Delete', exact: true }).click();
  const confirm = page.getByRole('dialog', { name: /Delete.*Disposable/ });
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/docs/' + document.id, async route => {
    if (route.request().method() === 'DELETE') await held;
    await route.continue();
  });
  try {
    await confirm.getByRole('button', { name: 'Delete', exact: true }).press('Enter');
    await expect(confirm).toHaveCount(0);
    await expect(file).toBeFocused();
  } finally {
    release();
  }
  await expect(file).toHaveCount(0);
  const project = await page.request.get('/api/projects/' + projectId);
  expect(project.ok()).toBeTruthy();
  await page.screenshot({ path: info.outputPath('after-files-delete.png') });
  await expect.soft(page).toHaveURL(projectUrl, { timeout: 1500 });
  await expect.soft(boardTab).toBeVisible({ timeout: 1500 });
  await expect(page.locator('.active-leaf:focus, .active-leaf :focus')).toHaveCount(1, { timeout: 1500 });
  await expect(page.locator('.pm-script:focus')).toHaveCount(0);
});
