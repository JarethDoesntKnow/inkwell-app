import { test, expect, type Page } from '@playwright/test';
import { asAdmin } from './helpers';

async function project(page: Page, name: string) {
  await asAdmin(page);
  const { project } = await (await page.request.post('/api/projects', { data: { name } })).json();
  const imp = await (
    await page.request.post(`/api/projects/${project.id}/import`, {
      multipart: { file: { name: 'Doomed.fountain', mimeType: 'text/plain', buffer: Buffer.from('INT. ROOM - DAY\n\nMaya waits.\n') } },
    })
  ).json();
  return { pid: project.id as string, docId: imp.document.id as string };
}

test('a script can be deleted from its row in the file tree, closing its tab', async ({ page }) => {
  const { pid, docId } = await project(page, `Delete script ${Date.now()}`);
  await page.goto(`/p/${pid}/d/${docId}`);
  await expect(page.locator('.pm-script:visible')).toBeVisible();
  const row = page.getByRole('treeitem').filter({ hasText: 'Doomed' });
  await row.hover();
  await row.getByRole('button', { name: 'Delete Doomed' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Delete “Doomed”?');
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByRole('treeitem').filter({ hasText: 'Doomed' })).toHaveCount(0);
  await expect(page.locator('.pm-script:visible')).toHaveCount(0);
  expect((await page.request.get(`/api/docs/${docId}/script`)).status()).toBe(404);
});

test('a script can be deleted from the command palette', async ({ page }) => {
  const { pid, docId } = await project(page, `Delete via palette ${Date.now()}`);
  await page.goto(`/p/${pid}/d/${docId}`);
  await expect(page.locator('.pm-script:visible')).toBeVisible();
  await page.keyboard.press('Control+p');
  await page.keyboard.type('Delete this document');
  await page.keyboard.press('Enter');
  await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByRole('treeitem').filter({ hasText: 'Doomed' })).toHaveCount(0);
});

test('an owner can delete a project from the home page', async ({ page }) => {
  const name = `Delete project ${Date.now()}`;
  const { pid } = await project(page, name);
  await page.goto('/');
  const card = page.locator('.project-card-wrap').filter({ hasText: name });
  await card.hover();
  await card.getByRole('button', { name: `Delete project ${name}` }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText(`Delete project “${name}”?`);
  await dialog.getByRole('button', { name: 'Delete project' }).click();
  await expect(page.locator('.project-card-wrap').filter({ hasText: name })).toHaveCount(0);
  expect((await page.request.get(`/api/projects/${pid}`)).ok()).toBe(false);
});

test('an owner can delete the open project from its page and lands on the project list', async ({ page }) => {
  const name = `Delete open project ${Date.now()}`;
  const { pid } = await project(page, name);
  await page.goto(`/p/${pid}`);
  await page.getByRole('button', { name: 'Delete project' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete project' }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { name: /Welcome back/ })).toBeVisible();
  await expect(page.locator('.project-card-wrap').filter({ hasText: name })).toHaveCount(0);
});

test('cancel and a failed deletion leave the script available', async ({ page }) => {
  const { pid, docId } = await project(page, `Cancel deletion ${Date.now()}`);
  await page.goto(`/p/${pid}/d/${docId}`);
  const row = page.getByRole('treeitem').filter({ hasText: 'Doomed' });
  await row.getByRole('button', { name: 'Delete Doomed' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await expect(row).toBeVisible();
  await page.route(`**/api/docs/${docId}`, (route) =>
    route.request().method() === 'DELETE'
      ? route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: 'Only an editor can delete this document.' }) })
      : route.continue(),
  );
  await row.getByRole('button', { name: 'Delete Doomed' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByText('Only an editor can delete this document.', { exact: true })).toBeVisible();
  await expect(row).toBeVisible();
  expect((await page.request.get(`/api/docs/${docId}/script`)).status()).toBe(200);
});

test('deleting a folder closes all its descendant tabs across split panes', async ({ page }) => {
  const { pid } = await project(page, `Delete folder ${Date.now()}`);
  const folder = (await (await page.request.post(`/api/projects/${pid}/docs`, { data: { kind: 'folder', name: 'Drafts' } })).json()).document;
  const child = (await (await page.request.post(`/api/projects/${pid}/docs`, { data: { kind: 'script', name: 'Child draft', parentId: folder.id } })).json())
    .document;
  await page.goto(`/p/${pid}/d/${child.id}`);
  await expect(page.locator('.pm-script:visible')).toBeVisible();
  await page.getByRole('button', { name: 'Split right', exact: true }).click();
  await expect(page.locator('.pm-script:visible')).toHaveCount(2);
  const row = page.getByRole('treeitem').filter({ hasText: 'Drafts' });
  await row.hover();
  await row.getByRole('button', { name: 'Delete Drafts', exact: true }).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Child draft', exact: true })).toHaveCount(0);
  await expect(page.locator('.pm-script:visible')).toHaveCount(0);
  await expect(row).toHaveCount(0);
  expect((await page.request.get(`/api/docs/${child.id}/script`)).status()).toBe(404);
});

test('view-only collaborators have no document or project delete buttons', async ({ page, browser }) => {
  const { pid, docId } = await project(page, `Read-only deletion ${Date.now()}`);
  const invite = await (await page.request.post(`/api/projects/${pid}/invites`, { data: { role: 'viewer' } })).json();
  const { newUserContext } = await import('./helpers');
  const viewer = await newUserContext(browser, 'Read-only crew', `delete-viewer-${Date.now()}@example.com`);
  await viewer.page.request.post(`/api/invites/${invite.token}/accept`);
  await viewer.page.goto(`/p/${pid}/d/${docId}`);
  await expect(viewer.page.locator('.pm-script:visible')).toBeVisible();
  await expect(viewer.page.getByRole('button', { name: 'Delete Doomed' })).toHaveCount(0);
  await viewer.page.goto(`/p/${pid}`);
  await expect(viewer.page.getByRole('button', { name: 'Delete project', exact: true })).toHaveCount(0);
  expect((await viewer.page.request.delete(`/api/projects/${pid}`)).status()).toBe(403);
  expect((await viewer.page.request.delete(`/api/docs/${docId}`)).status()).toBe(403);
  await viewer.ctx.close();
});

test('phone users can reach delete controls without hovering', async ({ page, browser }, testInfo) => {
  const name = `Mobile deletion ${Date.now()}`;
  const { pid } = await project(page, name);
  const mobile = await browser.newContext({
    storageState: await page.context().storageState(),
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const phone = await mobile.newPage();
  await phone.goto(`/p/${pid}`);
  await phone.getByRole('button', { name: 'Toggle left sidebar', exact: true }).tap();
  const removeScript = phone.getByRole('treeitem').filter({ hasText: 'Doomed' }).getByRole('button', { name: 'Delete Doomed' });
  await expect(removeScript).toBeVisible();
  const hit = await removeScript.boundingBox();
  expect(hit!.width).toBeGreaterThanOrEqual(44);
  expect(hit!.height).toBeGreaterThanOrEqual(44);
  await removeScript.tap();
  await phone.getByRole('dialog').getByRole('button', { name: 'Cancel' }).tap();
  await phone.goto('/');
  const card = phone.locator('.project-card-wrap').filter({ hasText: name });
  const removeProject = card.getByRole('button', { name: `Delete project ${name}` });
  await expect(removeProject).toBeVisible();
  expect(await removeProject.evaluate((e) => getComputedStyle(e).opacity)).toBe('1');
  expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await phone.screenshot({ path: testInfo.outputPath('mobile-delete.png') });
  await removeProject.tap();
  await phone.getByRole('dialog').getByRole('button', { name: 'Delete project', exact: true }).tap();
  await expect(card).toHaveCount(0);
  await mobile.close();
});
