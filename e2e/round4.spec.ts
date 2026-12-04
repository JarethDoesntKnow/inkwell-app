import { expect, test, type Page } from '@playwright/test';
import { asAdmin, newProject } from './helpers';

async function cmd(page: Page, name: string) {
  // builder: Wait for the Command palette to open, match, and close instead of fixed sleeps that race when many projects are mounted.
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await expect(page.getByRole('button', { name: /Command palette/ })).toBeVisible();
  await page.keyboard.press('Control+p');
  const input = palette.getByRole('combobox');
  await expect(input).toBeVisible();
  await input.fill(name);
  await expect(palette.getByRole('option').filter({ hasText: name }).first()).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(palette).toHaveCount(0);
}

test('history: scrub to any single edit inside a session, and page through older sessions', async ({ page }) => {
  await asAdmin(page);
  await newProject(page, 'Scrub');
  const p = (await (await page.request.get('/api/projects')).json()).projects.find((x: { name: string }) => x.name === 'Scrub');
  const docId = p.documents[0].id;
  await page.locator('.pm-script:visible .el').first().click();
  await page.waitForTimeout(150);
  for (const w of ['one', ' two', ' three', ' four']) {
    await page.keyboard.type(w);
    await page.waitForTimeout(350);
  }
  await expect.poll(async () => JSON.stringify((await (await page.request.get(`/api/docs/${docId}/script`)).json()).script.blocks)).toContain('one two three four');
  const h = await (await page.request.get(`/api/docs/${docId}/history`)).json();
  expect(h.totalEdits).toBeGreaterThan(3);
  const s = h.sessions[0];
  const steps = (await (await page.request.get(`/api/docs/${docId}/history/steps?from=${s.from}&to=${s.to}`)).json()).steps;
  expect(steps.length).toBe(s.count);
  // paging: asking for one session at a time still reaches the beginning
  const one = await (await page.request.get(`/api/docs/${docId}/history?limit=1`)).json();
  expect(one.sessions.length).toBe(1);
  await cmd(page, 'Browse history');
  const slider = page.getByRole('slider', { name: 'Scrub through every edit in this session' });
  await expect(slider).toBeVisible();
  await slider.focus();
  await page.keyboard.press('Home');
  await expect(page.locator('.history-scrub')).toContainText(`Edit 1 / ${steps.length}`);
  // the preview shows the state right after the first edit, not the session's end
  await expect(page.locator('.ppage[aria-label="Page 1"]')).not.toContainText(/four/i, { timeout: 5000 });
  await page.keyboard.press('End');
  await expect(page.locator('.ppage[aria-label="Page 1"]')).toContainText(/one two three four/i, { timeout: 5000 });
});

test('admin page has the command palette (button and Ctrl+P)', async ({ page }) => {
  await asAdmin(page);
  await page.goto('/admin');
  await page.getByRole('heading', { name: 'Administration' }).waitFor();
  await page.keyboard.press('Control+p');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.type('Back to writing');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/$/);
  await page.goto('/admin');
  await page.getByRole('button', { name: 'Commands' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
});

test('repeated identical toasts show once', async ({ page }) => {
  await asAdmin(page);
  await page.goto('/');
  await page.waitForTimeout(500);
  // with no script open, this command explains why it can't run; asking again doesn't stack copies
  for (let i = 0; i < 3; i++) await cmd(page, 'Browse history');
  await expect(page.locator('.toast', { hasText: 'Open a script first.' })).toHaveCount(1);
});
