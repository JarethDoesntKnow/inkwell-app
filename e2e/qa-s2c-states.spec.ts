import { expect, test, type Locator, type Page } from '@playwright/test';
import { createShot, shotProject } from './fixtures/shots';

test.use({ serviceWorkers: 'block' });

const button = (page: Page | Locator, name: string) => page.getByRole('button', { name, exact: true });
const script = (page: Page) => page.locator('.pm-script:visible');
const list = (page: Page) => page.locator('.shot-list:visible');
async function command(page: Page, name: string) {
  await page.keyboard.press('Control+p');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await expect(palette.getByRole('combobox')).toBeFocused();
  await page.keyboard.type(name);
  await expect(palette.getByRole('option').filter({ hasText: name }).first()).toBeVisible();
  await page.keyboard.press('Enter');
}

test('a shot list that fails to download explains the problem and recovers with Retry', async ({ page }) => {
  await shotProject(page);
  await page.route(/\/assets\/View-.*\.js/, route => route.abort());
  await button(page, 'Shot list').click();
  const alert = page.getByRole('alert').filter({ hasText: 'could not load' });
  await expect(alert).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('view-chunk-failed.png') });
  await page.unroute(/\/assets\/View-.*\.js/);
  await button(alert, 'Retry').click();
  await expect(page.getByRole('heading', { name: 'Shot list', exact: true })).toBeVisible();
  await expect(list(page)).toContainText('Select printable lines in the script');
});

test('a create dialog that fails to download offers Retry and Close and never edits the script', async ({ page }) => {
  await shotProject(page);
  await script(page).locator('.el').filter({ hasText: 'private action' }).click();
  await page.keyboard.press('End');
  await page.route(/\/assets\/AnchorModal-.*\.js/, route => route.abort());
  await command(page, 'Create shot from selection');
  const failed = page.getByRole('dialog', { name: 'Module unavailable' });
  await expect(failed).toBeVisible();
  await expect(failed.locator('.module-recovery-actions').getByRole('button', { name: 'Close', exact: true })).toBeVisible();
  // Avoid spacebar here because ModalFrame focuses Retry; test letters + undo/backspace.
  await page.keyboard.type('NeverInTheScript');
  await page.keyboard.press('Backspace');
  await expect(script(page)).not.toContainText('NeverInTheScript');
  await expect(script(page)).toContainText('private action.');
  await page.unroute(/\/assets\/AnchorModal-.*\.js/);
  await button(failed, 'Retry').click();
  const create = page.getByRole('dialog', { name: 'Create shot from selection' });
  await expect(create.getByLabel('Title')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(script(page)).toBeFocused();
  await expect(script(page)).not.toContainText('NeverInTheScript');
});

test('a lazy command that fails to download offers a Retry toast that completes the command', async ({ page }) => {
  await shotProject(page);
  await script(page).locator('.el').filter({ hasText: 'private action' }).click();
  await page.route(/\/assets\/commandActions-.*\.js/, route => route.abort());
  await command(page, 'Save named draft');
  const toast = page.getByText('This command could not load. Check your connection and try again.');
  await expect(toast).toBeVisible();
  await page.unroute(/\/assets\/commandActions-.*\.js/);
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Save draft' })).toBeVisible();
  await page.keyboard.press('Escape');
});

test('a failed PDF export says why, and a successful retry clears the stale error', async ({ page }) => {
  await shotProject(page);
  await createShot(page, 'Pdf retry');
  await page.route('**/fonts/**', route => route.fulfill({ status: 503, body: 'down' }));
  await button(page, 'Export PDF (1)').click();
  const alert = list(page).getByRole('alert');
  await expect(alert).toHaveText('The PDF font could not be loaded. Try again.');
  await page.unroute('**/fonts/**');
  const download = page.waitForEvent('download');
  await button(page, 'Export PDF (1)').click();
  expect((await download).suggestedFilename()).toBe('shots.pdf');
  await expect(alert, 'a stale export error after a successful export').toHaveCount(0);
});

test('a failed package export shows the server reason and clears after a successful export', async ({ page }) => {
  await shotProject(page);
  await createShot(page, 'Package retry');
  await page.route('**/export/production-package', route => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Package storage is busy.' }) }));
  await button(page, 'Export package').click();
  const alert = list(page).getByRole('alert');
  await expect(alert).toHaveText('Package storage is busy.');
  await page.unroute('**/export/production-package');
  const download = page.waitForEvent('download');
  await button(page, 'Export package').click();
  expect((await download).suggestedFilename()).toMatch(/\.inkwell-production\.zip$/);
  await expect(alert, 'a stale export error after a successful export').toHaveCount(0);
});

test('the Shots sidebar panel follows the active script, filters locally and recovers from an empty filter', async ({ page }, info) => {
  await shotProject(page);
  await createShot(page, 'Panel shot');
  await page.getByRole('tab', { name: 'Coverage', exact: true }).click();
  await page.getByRole('tab', { name: 'Shots', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'Right sidebar' }).locator('.shot-list');
  await expect(panel).toContainText('1-1 Panel shot');
  await panel.locator('.shot-filters').getByLabel('Search').fill('zzz');
  await expect(panel).toContainText('No shots match these filters.');
  await page.screenshot({ path: info.outputPath('panel-filtered.png') });
  await button(panel, 'Clear filters').click();
  await expect(panel).toContainText('1-1 Panel shot');
  await button(panel, '1-1 Panel shot').click();
  await expect(panel.getByRole('region', { name: /Shot inspector/ }).getByLabel('Title')).toHaveValue('Panel shot');
  await button(panel.getByRole('region', { name: /Shot inspector/ }), 'Go to script').click();
  await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe('The camera follows a private action.');
  await page.screenshot({ path: info.outputPath('panel-inspector.png') });
});

test('switching scripts resets scene filters in the Shots sidebar panel', async ({ page }) => {
  const { projectId } = await shotProject(page);
  await createShot(page, 'Script A shot');
  // Import a second script into the same project and add a shot there too.
  const response = await page.request.post('/api/projects/' + projectId + '/import', { multipart: {
    file: { name: 'Episode2.fountain', mimeType: 'text/plain', buffer: Buffer.from('INT. LAB - DAY\n\nA beaker bubbles.') },
  } });
  expect(response.ok()).toBeTruthy();
  const { document: doc2 } = await response.json();
  await page.goto('/p/' + projectId + '/d/' + doc2.id);
  await expect(script(page)).toContainText('beaker bubbles');
  await createShot(page, 'Script B shot', 'beaker bubbles');
  await page.getByRole('tab', { name: 'Episode2', exact: true }).click();
  await page.getByRole('tab', { name: 'Shots', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'Right sidebar' }).locator('.shot-list');
  await expect(panel).toContainText('1-1 Script B shot');
  // Filter by Episode2's scene, then switch back to Coverage script.
  await panel.locator('.shot-filters').getByLabel('Scene').selectOption({ label: '1 INT. LAB - DAY' });
  await expect(panel).toContainText('1-1 Script B shot');
  await page.getByRole('tab', { name: 'Coverage', exact: true }).click();
  // Coverage's active shot must appear instead of being hidden by Episode2's stale scene ID.
  await expect(panel).toContainText('1-1 Script A shot');
});

test('every empty state names the problem and the next step', async ({ page }) => {
  const { projectId, docId } = await shotProject(page);
  // Right sidebar Shots panel in a project with no open script.
  const emptyRes = await page.request.post('/api/projects', { data: { title: 'Empty Shots Project' } });
  const { project: emptyProj } = await emptyRes.json();
  await page.goto('/p/' + emptyProj.id);
  await page.getByRole('tab', { name: 'Shots', exact: true }).click();
  await expect(page.getByRole('complementary', { name: 'Right sidebar' })).toContainText('Open a script to see its shots.');

  // A script without scene headings.
  const response = await page.request.post('/api/projects/' + projectId + '/import', { multipart: {
    file: { name: 'Loose.fountain', mimeType: 'text/plain', buffer: Buffer.from('Just some action with no heading.') },
  } });
  const { document } = await response.json();
  await page.goto('/p/' + projectId + '/d/' + document.id);
  await expect(script(page)).toContainText('Just some action');
  await button(page, 'Shot list').click();
  await expect(list(page)).toContainText('Add a scene heading in the script to start planning shots.');

  // Every scene omitted.
  await page.goto('/p/' + projectId + '/d/' + docId);
  await expect(script(page)).toContainText('private action');
  for (const heading of ['INT. TEST ROOM', 'EXT. STREET']) {
    await script(page).locator('.el-scene').filter({ hasText: heading }).click();
    await command(page, 'Omit scene');
  }
  await button(page, 'Shot list').click();
  await expect(list(page)).toContainText('Every scene is omitted or cut. Restore a scene in the script to plan its shots.');
});
