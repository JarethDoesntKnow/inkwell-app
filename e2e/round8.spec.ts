import { expect, test, type Page } from '@playwright/test';
import { asAdmin, newUserContext } from './helpers';

async function cmd(page: Page, name: string) {
  await page.keyboard.press('Control+p');
  await page.waitForTimeout(150);
  await page.keyboard.type(name);
  await page.waitForTimeout(250);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(600);
}

const els = (page: Page) => page.locator('.pm-script:visible').evaluate((e) => [...e.querySelectorAll('.el')].map((x) => `${(x as HTMLElement).dataset.type}:${x.textContent}`));
const script = async (page: Page, docId: string) => (await (await page.request.get(`/api/docs/${docId}/script`)).json()).script;
const SRC = 'INT. ONE - DAY\n\nAnn types.\n\nINT. TWO - DAY\n\nB.\n';

async function open(page: Page, name: string, src = SRC) {
  const r = await (await page.request.post('/api/projects', { data: { name } })).json();
  const imp = await (await page.request.post(`/api/projects/${r.project.id}/import`, { multipart: { file: { name: 'x.fountain', mimeType: 'text/plain', buffer: Buffer.from(src) } } })).json();
  await page.goto(`/p/${r.project.id}/d/${imp.document.id}`);
  await page.locator('.pm-script:visible .el').first().waitFor();
  await page.waitForTimeout(1200);
  return { pid: r.project.id as string, docId: imp.document.id as string };
}

async function revise(page: Page, words = ' Revised words.') {
  await page.locator('.pm-script:visible .el-action').first().click();
  await page.waitForTimeout(150);
  await cmd(page, 'Start next revision color');
  await page.locator('.pm-script:visible .el-action').last().click();
  await page.waitForTimeout(150);
  await page.keyboard.press('End');
  await page.keyboard.type(words);
  await page.waitForTimeout(800);
}

test('with only Cards open, Reject all opens the script, asks first, and can be undone', async ({ page }) => {
  await asAdmin(page);
  const { docId } = await open(page, 'Cards reject');
  await revise(page);
  await cmd(page, 'Open index cards');
  await page.locator('.tab', { hasText: /^Cards|Index cards/ }).first().waitFor();
  // close the script tab so only Cards is left
  const scriptTab = page.locator('.tab').filter({ has: page.locator('.tab-close') }).first();
  await scriptTab.hover();
  await scriptTab.locator('.tab-close').click();
  await page.waitForTimeout(400);
  await expect(page.locator('.pm-script:visible')).toHaveCount(0);
  await cmd(page, 'Reject all revisions');
  await expect(page.getByRole('dialog')).toContainText('Reject');
  await page.getByRole('dialog').getByRole('button', { name: 'Reject', exact: true }).click();
  await expect.poll(async () => JSON.stringify((await script(page, docId)).blocks)).not.toContain('Revised words.');
  await page.waitForTimeout(300);
  await page.keyboard.press('Control+z');
  await expect.poll(async () => JSON.stringify((await script(page, docId)).blocks)).toContain('Revised words.');
});

test('the Revisions panel Reject all can be undone straight away with Ctrl+Z', async ({ page }) => {
  await asAdmin(page);
  await open(page, 'Panel reject');
  await revise(page);
  const before = await els(page);
  await page.getByRole('tab', { name: 'Revisions', exact: true }).click();
  await page.getByRole('button', { name: 'Reject all' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Reject', exact: true }).click();
  await expect.poll(() => els(page)).toContain('action:B.');
  await page.waitForTimeout(200);
  await page.keyboard.press('Control+z');
  await expect.poll(() => els(page)).toEqual(before);
});

test('rejecting removes the lines a revision added and keeps scene numbers', async ({ page }) => {
  await asAdmin(page);
  const { docId } = await open(page, 'Reject lines');
  await page.locator('.pm-script:visible .el-action').first().click();
  await page.waitForTimeout(150);
  await cmd(page, 'Start next revision color');
  await page.locator('.pm-script:visible .el-action').first().click();
  await page.waitForTimeout(150);
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.type('EXT. ADDED SCENE - NIGHT', { delay: 10 });
  await page.keyboard.press('Escape');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Added action.', { delay: 5 });
  await page.waitForTimeout(800);
  await cmd(page, 'Reject all revisions');
  await page.getByRole('dialog').getByRole('button', { name: 'Reject', exact: true }).click();
  await expect.poll(async () => (await script(page, docId)).blocks.filter((b: { type: string }) => b.type === 'scene').length).toBe(2);
  const csv = await (await page.request.get(`/api/docs/${docId}/export/csv`)).text();
  expect(csv).toMatch(/\n2,INT\. TWO - DAY/);
  expect(await els(page)).not.toContain('scene:');
});

test('rejecting a later draft brings struck text back still marked by the earlier draft', async ({ page }) => {
  await asAdmin(page);
  await open(page, 'Two drafts');
  await revise(page, ' Blue words here.');
  await cmd(page, 'Start next revision color');
  await page.locator('.pm-script:visible .el-action').last().click();
  await page.waitForTimeout(150);
  await page.keyboard.press('End');
  for (let i = 0; i < 6; i++) await page.keyboard.press('Backspace');
  await page.waitForTimeout(600);
  await expect(page.locator('.pm-script span.del')).toHaveCount(1);
  await page.getByRole('tab', { name: 'Revisions', exact: true }).click();
  await page.getByRole('button', { name: /^Reject Pink/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Reject', exact: true }).click();
  await expect(page.locator('.pm-script span.del')).toHaveCount(0);
  const blue = await page.locator('.pm-script:visible span.rev').allInnerTexts();
  expect(blue.join('')).toContain('here.');
});

test('revision-admin changes reach an open editor without a reload, and are enforced', async ({ page, browser }) => {
  await asAdmin(page);
  const { pid, docId } = await open(page, 'Rev admin live');
  await revise(page, ' Owner revised text.');
  const rex = await newUserContext(browser, 'Rex Editor', 'rex@example.com');
  await page.request.post(`/api/projects/${pid}/members`, { data: { email: 'rex@example.com', role: 'editor' } });
  const rexId = (await (await rex.page.request.get('/api/me')).json()).user.id;
  await page.request.patch(`/api/projects/${pid}/members/${rexId}`, { data: { revisionAdmin: true } });
  await rex.page.goto(`/p/${pid}/d/${docId}`);
  await rex.page.locator('.pm-script:visible .el').first().waitFor();
  await rex.page.waitForTimeout(1200);
  // revoked while the script is open
  await page.request.patch(`/api/projects/${pid}/members/${rexId}`, { data: { revisionAdmin: false } });
  await expect(rex.page.locator('.toast', { hasText: 'no longer accept or reject' })).toBeVisible({ timeout: 10000 });
  await rex.page.locator('.pm-script:visible .el-action').first().click();
  await rex.page.waitForTimeout(150);
  await cmd(rex.page, 'Reject all revisions');
  await expect(rex.page.getByRole('dialog')).toHaveCount(0);
  expect(JSON.stringify((await script(page, docId)).blocks)).toContain('Owner revised text.');
  // granted again: works without reloading
  await page.request.patch(`/api/projects/${pid}/members/${rexId}`, { data: { revisionAdmin: true } });
  await expect(rex.page.locator('.toast', { hasText: 'can now accept and reject' })).toBeVisible({ timeout: 10000 });
  await rex.page.waitForTimeout(500);
  await cmd(rex.page, 'Reject all revisions');
  await rex.page.getByRole('dialog').getByRole('button', { name: 'Reject', exact: true }).click();
  await expect.poll(async () => JSON.stringify((await script(page, docId)).blocks)).not.toContain('Owner revised text.');
  await rex.ctx.close();
});
