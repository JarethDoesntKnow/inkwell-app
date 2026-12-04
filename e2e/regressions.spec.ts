import { expect, test } from '@playwright/test';
import { asAdmin, elements, newProject } from './helpers';

test.describe.configure({ mode: 'serial' });

test('markdown notes never execute stored HTML/script (also for a second browser)', async ({ page, browser }) => {
  await asAdmin(page);
  await newProject(page, 'XSS Check');
  await page.keyboard.press('Control+p');
  await page.keyboard.type('New note');
  await page.keyboard.press('Enter');
  await page.locator('.cm-content').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('\n<img src=x onerror="window.__xss=1"> <a href="javascript:window.__xss=2">x</a> <script>window.__xss=3</script>\n');
  await page.waitForTimeout(800);
  expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
  const url = page.url();
  const ctx2 = await browser.newContext();
  const p2 = await ctx2.newPage();
  await p2.goto('/login');
  await p2.getByLabel('Email').fill('ada@example.com');
  await p2.getByLabel('Password').fill('password123');
  await p2.getByRole('button', { name: 'Sign in' }).click();
  await expect(p2.getByRole('navigation', { name: 'Ribbon' })).toBeVisible();
  await p2.goto(url);
  await expect(p2.locator('.md-preview')).toContainText('Untitled note');
  await p2.waitForTimeout(800);
  expect(await p2.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
  expect(await p2.locator('.md-preview img[onerror], .md-preview a[href^="javascript"], .md-preview script').count()).toBe(0);
  await ctx2.close();
});

test('palette editing commands do what their keys do', async ({ page }) => {
  await asAdmin(page);
  await newProject(page, 'Palette Edit');
  await page.locator('.pm-script .el').first().click();
  await page.keyboard.type('int. hall - day');
  const run = async (name: string) => {
    await page.keyboard.press('Control+p');
    await page.keyboard.type(name);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(300);
  };
  await run('New element / smart Enter');
  await page.keyboard.type('Doors slam.');
  await expect.poll(() => elements(page)).toEqual(['scene: int. hall - day', 'action: Doors slam.']);
  await run('New element / smart Enter');
  await run('Next element type (Tab)');
  await expect.poll(async () => (await elements(page)).at(-1)).toBe('character: ');
});

test('default shortcuts are unique', async ({ page }) => {
  await asAdmin(page);
  await page.keyboard.press('Control+/');
  const rows = await page.locator('[role="dialog"] .row:has(kbd)').evaluateAll((els) => els.map((e) => [e.querySelector('.grow')?.textContent || '', e.querySelector('kbd')?.textContent || '']));
  const commandRows = rows.filter(([name]) => !/Cycle element|Previous element type$|Next element \(|Change element|Pick an autocomplete|Typing these|On an empty dialogue/.test(name));
  const seen = new Map<string, string>();
  const dupes: string[] = [];
  for (const [name, key] of commandRows) {
    if (seen.has(key) && seen.get(key) !== name) dupes.push(`${key}: ${seen.get(key)} / ${name}`);
    seen.set(key, name);
  }
  expect(dupes).toEqual([]);
});

test('switching sidebar panels (chat → call → others) never blanks the app', async ({ page }) => {
  await asAdmin(page);
  await newProject(page, 'Panels');
  for (const name of ['Chat', 'Call', 'Comments', 'Chat', 'Outline', 'Revisions', 'Statistics', 'History', 'Bookmarks', 'Checks', 'Call', 'Chat']) {
    await page.getByRole('tab', { name, exact: true }).click();
    await page.waitForTimeout(250);
    await expect(page.getByRole('navigation', { name: 'Ribbon' })).toBeVisible();
  }
  await expect(page.locator('.sidebar.right')).toContainText(/Chat/);
});

test('margin ruler is keyboard operable (Arrow = this line, Shift+Arrow = all lines of the type)', async ({ page }) => {
  await asAdmin(page);
  await newProject(page, 'Ruler');
  await page.locator('.pm-script .el').first().click();
  await page.keyboard.type('int. a - day');
  await page.keyboard.press('Enter');
  await page.keyboard.type('One.');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Two.');
  await page.waitForTimeout(200);
  const handle = page.getByRole('slider', { name: /^Left margin of Action/ });
  await expect(handle).toHaveAttribute('aria-valuenow', '1.5');
  await handle.focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(handle).toHaveAttribute('aria-valuenow', '1.7');
  const ml = (i: number) => page.locator('.pm-script .el-action').nth(i).evaluate((e) => getComputedStyle(e).marginLeft);
  await expect.poll(() => ml(1)).toBe(`${1.7 * 96}px`);
  expect(await ml(0)).toBe(`${1.5 * 96}px`);
  await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(() => ml(0)).toBe(`${1.8 * 96}px`);
});
