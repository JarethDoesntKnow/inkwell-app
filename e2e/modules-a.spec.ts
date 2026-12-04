import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { asAdmin, newProject, newUserContext } from './helpers';

async function command(page: Page, name: string) {
  await page.keyboard.press('Control+p');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette.getByRole('combobox').fill(name);
  await palette.getByRole('option').filter({ hasText: name }).first().click();
}

async function script(page: Page, name: string) {
  await asAdmin(page);
  const { project } = await (await page.request.post('/api/projects', { data: { name } })).json();
  const { document } = await (await page.request.post(`/api/projects/${project.id}/import`, {
    multipart: { file: { name: 'scene.fountain', mimeType: 'text/plain', buffer: Buffer.from('INT. ROOM - DAY\n\nFirst action.\n\nSecond action.\n') } },
  })).json();
  const url = `/p/${project.id}/d/${document.id}`;
  await page.goto(url);
  await expect(page.getByText('Saved & synced')).toBeVisible();
  return { project, url };
}

test('Escape restores script focus after a palette confirmation', async ({ page }) => {
  await script(page, 'Modal focus');
  const editor = page.locator('.pm-script');
  await editor.getByText('First action.').click();
  await command(page, 'Delete this document');
  // builder: The palette also contains Delete. Wait for the confirmation before dismissing it.
  await expect(page.getByRole('dialog', { name: /Delete.*scene/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(editor).toBeFocused();
});

test.describe('held palette command', () => {
  test.use({ serviceWorkers: 'block' });

  test('Escape returns focus when a command is still loading', async ({ page }) => {
    let release!: () => void;
    let requested!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const pending = new Promise<void>(resolve => { requested = resolve; });
    await page.route('**/assets/commandActions-*.js', async route => {
      const response = await route.fetch();
      if ((await response.text()).includes('file:delete')) {
        requested();
        await held;
      }
      await route.fulfill({ response });
    });
    try {
      await script(page, 'Pending modal focus');
      const editor = page.getByRole('textbox', { name: 'Screenplay' });
      await editor.getByText('First action.').click();
      await expect(editor).toBeFocused();
      await command(page, 'Delete this document');
      await pending;
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      release();
      await expect(editor).toHaveAttribute('contenteditable', 'true');
      await expect(editor).toBeFocused();
      await expect(page.getByRole('dialog')).toHaveCount(0);
    } finally { release(); }
  });
});

test('mind map exports its outline as Markdown', async ({ page }) => {
  await asAdmin(page);
  await newProject(page, 'Mind outline');
  await command(page, 'New mind map');
  await expect(page.locator('.mm-node.root')).toHaveText('Mind map');
  await command(page, 'Export / print…');
  const dialog = page.getByRole('dialog', { name: 'Export mind map' });
  await dialog.getByRole('radio', { name: /Markdown/ }).click();
  const downloaded = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Export', exact: true }).click();
  expect(await readFile((await (await downloaded).path())!, 'utf8')).toBe('- Mind map\n');
});

test('title page saves and reopens, and cancel keeps the saved fields', async ({ page }) => {
  await script(page, 'Title page fields');
  const dialog = page.getByRole('dialog', { name: 'Title page', exact: true });
  await command(page, 'Edit title page');
  const title = dialog.getByPlaceholder('THE TITLE');
  await expect(title).toBeVisible();
  // Wait for the modal's delayed collaboration refresh before entering data.
  await page.waitForTimeout(450);
  await title.fill('The saved title');
  await dialog.getByRole('button', { name: 'Save title page' }).click();
  await command(page, 'Edit title page');
  await expect(title).toHaveValue('The saved title');
  await title.fill('Discard this title');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await command(page, 'Edit title page');
  await expect(title).toHaveValue('The saved title');
});

test('bookmarks pin, navigate and unpin, with read-only navigation for a viewer', async ({ page, browser }) => {
  const { project, url } = await script(page, 'Bookmarks');
  const editor = page.locator('.pm-script');
  await editor.getByText('Second action.').click();
  await page.keyboard.press('Control+Alt+b');
  const pin = page.getByRole('button', { name: 'Second action.', exact: true });
  await expect(pin).toBeVisible();
  await editor.getByText('First action.').click();
  await pin.click();
  await expect(editor).toBeFocused();
  expect(await page.evaluate(() => window.getSelection()?.anchorNode?.textContent)).toBe('Second action.');

  const viewer = await newUserContext(browser, 'Pin Viewer', 'pin-viewer@example.com');
  try {
    const response = await page.request.post(`/api/projects/${project.id}/members`, { data: { email: 'pin-viewer@example.com', role: 'viewer' } });
    expect(response.ok()).toBe(true);
    await viewer.page.goto(url);
    await expect(viewer.page.locator('.pm-script')).toHaveAttribute('contenteditable', 'false');
    await viewer.page.getByRole('tab', { name: 'Bookmarks' }).click();
    await viewer.page.getByRole('button', { name: 'Second action.', exact: true }).click();
    await expect(viewer.page.locator('.pm-script .flash')).toContainText('Second action.');
  } finally {
    await viewer.ctx.close();
  }
  await page.keyboard.press('Control+Alt+b');
  await expect(pin).toHaveCount(0);
});

test('stored theme and CSS snippet survive reload and Clear removes the CSS', async ({ page }) => {
  await asAdmin(page);
  await page.keyboard.press('Control+,');
  await page.getByLabel('Theme', { exact: true }).selectOption('light');
  const css = page.getByLabel('CSS snippet');
  await css.fill(':root { --appearance-test: loaded; }');
  await page.getByRole('button', { name: 'Apply snippet' }).click();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  const property = () => page.locator('html').evaluate(el => getComputedStyle(el).getPropertyValue('--appearance-test').trim());
  await expect.poll(property).toBe('loaded');
  await page.keyboard.press('Control+,');
  await expect(css).toHaveValue(':root { --appearance-test: loaded; }');
  await page.getByRole('button', { name: 'Clear', exact: true }).click();
  await expect.poll(property).toBe('');
  await page.reload();
  await expect.poll(property).toBe('');
});

test('closing ReadAloud cancels browser playback and reopening is idle', async ({ page }) => {
  await page.addInitScript(() => {
    const counts = { speak: 0, cancel: 0 };
    Object.assign(window, { speechCounts: counts });
    speechSynthesis.speak = () => { counts.speak++; };
    speechSynthesis.cancel = () => { counts.cancel++; };
  });
  await script(page, 'Speech cleanup');
  await page.keyboard.press('Control+Alt+r');
  const dialog = page.getByRole('dialog', { name: 'ReadAloud' });
  await dialog.getByLabel('Voice engine').selectOption('browser');
  await dialog.getByRole('button', { name: 'Play from cursor' }).click();
  await expect(dialog.getByRole('button', { name: 'Pause' })).toBeVisible();
  const counts = () => page.evaluate(() => (window as unknown as { speechCounts: { speak: number; cancel: number } }).speechCounts);
  const before = await counts();
  expect(before.speak).toBe(1);
  await dialog.getByRole('button', { name: 'Close ReadAloud' }).click();
  await expect(dialog).toHaveCount(0);
  expect((await counts()).cancel).toBeGreaterThan(before.cancel);
  await page.keyboard.press('Control+Alt+r');
  await expect(dialog.getByRole('button', { name: 'Play from cursor' })).toBeVisible();
});
