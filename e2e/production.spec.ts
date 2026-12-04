import { expect, test, type Page } from '@playwright/test';
import { asAdmin, elements, newProject, newUserContext } from './helpers';

test.describe.configure({ mode: 'default' });

async function cmd(page: Page, name: string) {
  await page.waitForTimeout(150);
  await page.keyboard.press('Control+p');
  await page.keyboard.type(name);
  await page.waitForTimeout(150);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
}

async function importScript(page: Page, name: string, text: string) {
  const projects = (await (await page.request.get('/api/projects')).json()).projects;
  const pid = projects.find((p: { name: string }) => p.name === name).id;
  const r = await page.request.post(`/api/projects/${pid}/import`, { multipart: { file: { name: 'script.fountain', mimeType: 'text/plain', buffer: Buffer.from(text) } } });
  const doc = (await r.json()).document;
  await page.goto(`/p/${pid}/d/${doc.id}`);
  await expect(page.locator('.pm-script:visible')).toBeVisible();
  await page.waitForTimeout(1200);
  return { pid, docId: doc.id };
}

const scenes = (n: number) => Array.from({ length: n }, (_, i) => `INT. ROOM ${i + 1} - DAY\n\n${'Something happens here and it takes a while to describe properly. '.repeat(6)}\n\nBOB\nLine ${i + 1}.\n`).join('\n\n');

test('cards drag reorders the script', async ({ page }) => {
  await asAdmin(page);
  await newProject(page, 'Cards Order');
  const { docId } = await importScript(page, 'Cards Order', scenes(3));
  await cmd(page, 'Open index cards');
  const cards = page.locator('.index-card[aria-label^="Scene"]:visible');
  await expect(cards).toHaveCount(3);
  await cards.nth(2).dragTo(cards.nth(0));
  await page.waitForTimeout(800);
  const heads = async () => ((await (await page.request.get(`/api/docs/${docId}/script`)).json()).script.blocks as { type: string; runs: { text: string }[] }[]).filter((b) => b.type === 'scene').map((b) => b.runs.map((r) => r.text).join(''));
  await expect.poll(heads).toEqual(['INT. ROOM 3 - DAY', 'INT. ROOM 1 - DAY', 'INT. ROOM 2 - DAY']);
});

test('locked pages create A-pages; locked scene numbers create A-scenes; omit scene', async ({ page }) => {
  await asAdmin(page);
  await newProject(page, 'Locks');
  await importScript(page, 'Locks', scenes(8));
  const pages = Number((await page.locator('.statusbar').innerText()).match(/\/ (\d+)/)![1]);
  expect(pages).toBeGreaterThan(1);
  await cmd(page, 'Lock pages');
  await cmd(page, 'Lock scene numbers');
  // add text on page 1 so it overflows: a new scene after scene 1
  await page.locator('.pm-script:visible .el-dialogue').first().click();
  await page.waitForTimeout(150);
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.type('int. inserted - night');
  await page.keyboard.press('Enter');
  for (let i = 0; i < 6; i++) await page.keyboard.type('A long inserted paragraph that pushes everything down the page. ');
  await page.waitForTimeout(1200);
  await expect(page.locator('.pm-script:visible .el-scene[data-scene="1A"]')).toHaveText(/inserted - night/i);
  await expect(page.locator('.pm-script:visible .pb-num', { hasText: /^1A\.$/ })).toHaveCount(1);
  // omit scene 2: keeps number, shows OMITTED
  await page.locator('.pm-script:visible .el-scene[data-scene="2"]').click();
  await cmd(page, 'Omit scene');
  await expect(page.locator('.pm-script:visible .el-scene.omitted[data-scene="2"]')).toHaveCount(1);
});

test('filters hide and show the right lines', async ({ page }) => {
  await asAdmin(page);
  await newProject(page, 'Filters');
  await importScript(page, 'Filters', 'INT. A - DAY\n\nAction one.\n\nBOB\nHi.\n\nANN\nHello.\n\n[[A note]]\n\nCLOSE ON THE DOOR\n');
  await cmd(page, 'Filter: non-dialogue only');
  await expect(page.locator('.pm-script:visible .el-dialogue:visible')).toHaveCount(0);
  await expect(page.locator('.pm-script:visible .el-action:visible')).not.toHaveCount(0);
  await cmd(page, 'Clear filter');
  await cmd(page, 'Filter: hide notes');
  await expect(page.locator('.pm-script:visible .el-note:visible')).toHaveCount(0);
  await cmd(page, 'Clear filter');
  await expect(page.locator('.pm-script:visible .el-dialogue:visible')).toHaveCount(2);
});

test('project password, line locks between users and mention notifications', async ({ page, browser }) => {
  await asAdmin(page);
  await newProject(page, 'Secured');
  const { pid, docId } = await importScript(page, 'Secured', 'INT. VAULT - NIGHT\n\nThe safe is open.\n');
  await page.request.patch(`/api/projects/${pid}`, { data: { password: 'opensesame' } });
  const bob = await newUserContext(browser, 'Carol Collab', 'carol@example.com');
  await page.request.post(`/api/projects/${pid}/members`, { data: { email: 'carol@example.com', role: 'editor' } });
  // Carol must unlock
  await bob.page.goto(`/p/${pid}`);
  await expect(bob.page.getByText('Password protected project')).toBeVisible();
  await bob.page.getByLabel('Project password').fill('opensesame');
  await bob.page.getByRole('button', { name: 'Unlock' }).click();
  await expect(bob.page.locator('.tree-item', { hasText: 'Secured' }).or(bob.page.locator('.tree-item', { hasText: 'script' }))).not.toHaveCount(0);
  // Ada locks the action line
  await page.locator('.pm-script:visible .el-action').click();
  await cmd(page, 'Lock / unlock line');
  await page.waitForTimeout(800);
  await bob.page.goto(`/p/${pid}/d/${docId}`);
  await expect(bob.page.locator('.pm-script:visible .el-action.locked-other')).toBeVisible({ timeout: 15000 });
  await bob.page.locator('.pm-script:visible .el-action').click();
  await bob.page.waitForTimeout(150);
  await bob.page.keyboard.type('XYZ');
  await page.waitForTimeout(800);
  await expect(page.locator('.pm-script:visible .el-action')).toContainText('The safe is open.');
  await expect(page.locator('.pm-script:visible .el-action')).not.toContainText('XYZ');
  // Ada mentions Carol in a comment -> Carol gets a notification
  await page.locator('.pm-script:visible .el-scene').click();
  await page.waitForTimeout(150);
  await page.keyboard.press('Control+Alt+m');
  await page.keyboard.type('@Car');
  await page.keyboard.press('Enter');
  await page.keyboard.type('please check this');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await (await bob.page.request.get('/api/notifications')).json()).unread, { timeout: 10000 }).toBeGreaterThan(0);
  await bob.ctx.close();
});

test('history restore and named drafts', async ({ page }) => {
  await asAdmin(page);
  await newProject(page, 'History');
  const { docId } = await importScript(page, 'History', 'INT. A - DAY\n\nOriginal text.\n');
  await page.request.post(`/api/docs/${docId}/snapshots`, { data: { name: 'First draft' } });
  await page.locator('.pm-script:visible .el-action').click();
  await page.waitForTimeout(150);
  await page.keyboard.press('End');
  await page.keyboard.type(' Changed later.');
  await page.waitForTimeout(2500);
  await cmd(page, 'Browse history');
  await page.locator('.timeline-item', { hasText: 'First draft' }).click();
  await page.getByRole('button', { name: 'Restore this version' }).click();
  await page.getByRole('button', { name: 'Restore', exact: true }).click();
  await page.locator('.tab', { hasText: 'History' }).first().waitFor();
  await page.locator('[role="tab"]', { hasText: /^History$/ }).first().click().catch(() => undefined);
  await expect.poll(async () => (await (await page.request.get(`/api/docs/${docId}/script`)).json()).script.blocks[1].runs[0].text).toBe('Original text.');
});

test('PWA: manifest and service worker', async ({ page }) => {
  await asAdmin(page);
  const m = await (await page.request.get('/manifest.webmanifest')).json();
  expect(m.name).toBe('Inkwell');
  await expect.poll(() => page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration())), { timeout: 15000 }).toBe(true);
  void elements;
});
