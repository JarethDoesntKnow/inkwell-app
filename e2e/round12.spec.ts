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
const SRC = 'INT. ONE - DAY\n\nAnn types.\n\nINT. TWO - DAY\n\nBob stays put.\n\nMore action here.\n\nINT. THREE - DAY\n\nCarl acts.\n';
async function open(page: Page, name: string, src = SRC) {
  const r = await (await page.request.post('/api/projects', { data: { name } })).json();
  const imp = await (await page.request.post(`/api/projects/${r.project.id}/import`, { multipart: { file: { name: 'x.fountain', mimeType: 'text/plain', buffer: Buffer.from(src) } } })).json();
  await page.goto(`/p/${r.project.id}/d/${imp.document.id}`);
  await page.locator('.pm-script:visible .el').first().waitFor();
  await page.waitForTimeout(1200);
  return { pid: r.project.id as string, docId: imp.document.id as string };
}
const script = async (page: Page, docId: string) => (await (await page.request.get(`/api/docs/${docId}/script`)).json()).script;

test('Cards refuses to rename, delete or move a scene a collaborator has locked', async ({ page, browser }) => {
  await asAdmin(page);
  const { pid, docId } = await open(page, 'Cards locks');
  await page.locator('.pm-script:visible .el-action').first().click();
  await page.waitForTimeout(150);
  await cmd(page, 'Lock / unlock scene');
  await expect(page.locator('.pm-script:visible .locked-me')).not.toHaveCount(0);
  const ed = await newUserContext(browser, 'Lena Editor', 'lena@example.com');
  await page.request.post(`/api/projects/${pid}/members`, { data: { email: 'lena@example.com', role: 'editor' } });
  await ed.page.goto(`/p/${pid}/d/${docId}`);
  await ed.page.locator('.pm-script:visible .el').first().waitFor();
  await ed.page.waitForTimeout(1200);
  await cmd(ed.page, 'Open index cards');
  const card = ed.page.getByLabel(/^Scene 1:/);
  await card.locator('[data-tooltip="Double-click to edit heading"]').dblclick();
  await ed.page.keyboard.press('Control+a');
  await ed.page.keyboard.type('EXT. ELSEWHERE - DAY');
  await ed.page.keyboard.press('Enter');
  await expect(ed.page.locator('.toast', { hasText: 'locked by a collaborator' })).toBeVisible();
  await ed.page.getByLabel(/^Scene 1:/).getByRole('button', { name: 'Delete scene' }).click();
  await expect(ed.page.getByRole('dialog')).toHaveCount(0);
  await ed.page.waitForTimeout(800);
  const blocks = JSON.stringify((await script(page, docId)).blocks);
  expect(blocks).toContain('INT. ONE - DAY');
  expect(blocks).toContain('Ann types.');
  expect(blocks).not.toContain('ELSEWHERE');
  await ed.ctx.close();
});

test('restoring an omitted heading in a revision is undone by Reject', async ({ page }) => {
  await asAdmin(page);
  await open(page, 'Restore omitted');
  await page.locator('.pm-script:visible .el-action').nth(1).click();
  await page.waitForTimeout(150);
  await cmd(page, 'Omit scene');
  await expect(page.locator('.pm-script:visible .el.omitted')).toHaveCount(1);
  await page.locator('.pm-script:visible .el.omitted').click();
  await page.waitForTimeout(150);
  await cmd(page, 'Start next revision color');
  await page.locator('.pm-script:visible .el.omitted').click();
  await page.waitForTimeout(150);
  await cmd(page, 'Restore omitted scene heading');
  await expect(page.locator('.pm-script:visible .el.omitted')).toHaveCount(0);
  await expect(page.locator('.pm-script:visible .el-scene.has-rev')).toHaveCount(1);
  await page.locator('.pm-script:visible .el-action').first().click();
  await cmd(page, 'Reject all revisions');
  await page.getByRole('dialog').getByRole('button', { name: 'Reject', exact: true }).click();
  await expect(page.locator('.pm-script:visible .el.omitted')).toHaveCount(1);
});

test('an accepted omission reads just OMITTED; a revised heading keeps its right-hand number', async ({ page }) => {
  await asAdmin(page);
  const { docId } = await open(page, 'Accept omit');
  await page.locator('.pm-script:visible .el-action').first().click();
  await page.waitForTimeout(150);
  await cmd(page, 'Start next revision color');
  // revise heading 1: the right number stays next to the asterisk
  await page.locator('.pm-script:visible .el-scene').first().click();
  await page.waitForTimeout(150);
  await page.keyboard.press('End');
  await page.keyboard.type('X');
  await page.waitForTimeout(400);
  const after = await page.locator('.pm-script:visible .el-scene').first().evaluate((el) => getComputedStyle(el, '::after').content);
  expect(after).toContain('1');
  expect(after).toContain('*');
  await page.locator('.pm-script:visible .el-action').nth(1).click();
  await page.waitForTimeout(150);
  await cmd(page, 'Omit scene');
  await cmd(page, 'Accept all revisions');
  await page.getByRole('dialog').getByRole('button', { name: 'Accept', exact: true }).click();
  await page.waitForTimeout(600);
  const om = (await script(page, docId)).blocks.find((b: { omitted?: boolean }) => b.omitted);
  expect(om.runs.map((r: { text: string }) => r.text).join('')).toBe('');
});

test('struck lines do not count toward the page count, like the PDF', async ({ page }) => {
  await asAdmin(page);
  const scenes = Array.from({ length: 14 }, (_, i) => `INT. ROOM ${i + 1} - DAY\n\n${'A line of action that takes up space on the page. '.repeat(3)}\n\nMAYA\n${'Something to say about it all. '.repeat(3)}\n`).join('\n');
  const { docId } = await open(page, 'Page count', scenes);
  const pageCount = async () => (await page.locator('.statusbar, footer').first().innerText()).match(/Page \d+ \/ (\d+)/)?.[1];
  await page.locator('.pm-script:visible .el-action').first().click();
  await page.waitForTimeout(150);
  await cmd(page, 'Start next revision color');
  // strike scenes 2-6
  await page.locator('.pm-script:visible .el-scene').nth(1).click();
  await page.waitForTimeout(150);
  await page.keyboard.press('Home');
  for (let i = 0; i < 20; i++) await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Backspace');
  await page.waitForTimeout(1200);
  const pdf = await (await page.request.get(`/api/docs/${docId}/export/pdf`)).body();
  const pdfPages = (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length; // no title page in this script
  await expect.poll(pageCount).toBe(String(pdfPages));
});
