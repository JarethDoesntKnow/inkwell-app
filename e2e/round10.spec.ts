import { expect, test, type Page } from '@playwright/test';
import { asAdmin } from './helpers';

async function cmd(page: Page, name: string) {
  await page.keyboard.press('Control+p');
  await page.waitForTimeout(150);
  await page.keyboard.type(name);
  await page.waitForTimeout(250);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(600);
}

const els = (page: Page) => page.locator('.pm-script:visible').evaluate((e) => [...e.querySelectorAll('.el')].map((x) => `${(x as HTMLElement).dataset.type}:${[...x.childNodes].filter((n) => !(n as HTMLElement).classList?.contains('pm-pb')).map((n) => n.textContent).join('')}`));
const SRC = 'INT. ONE - DAY\n\nAnn types.\n\nINT. TWO - DAY\n\nBob stays put.\n\nINT. THREE - DAY\n\nCarl acts.\n';

async function open(page: Page, name: string, src = SRC) {
  const r = await (await page.request.post('/api/projects', { data: { name } })).json();
  const imp = await (await page.request.post(`/api/projects/${r.project.id}/import`, { multipart: { file: { name: 'x.fountain', mimeType: 'text/plain', buffer: Buffer.from(src) } } })).json();
  await page.goto(`/p/${r.project.id}/d/${imp.document.id}`);
  await page.locator('.pm-script:visible .el').first().waitFor();
  await page.waitForTimeout(1200);
  return { docId: imp.document.id as string };
}
async function startDraft(page: Page) {
  await page.locator('.pm-script:visible .el-action').first().click();
  await page.waitForTimeout(150);
  await cmd(page, 'Start next revision color');
}
async function reject(page: Page, label = 'Reject all revisions') {
  await cmd(page, label);
  await page.getByRole('dialog').getByRole('button', { name: 'Reject', exact: true }).click();
  await page.waitForTimeout(600);
}

test('in a revision, renaming and deleting scenes from Cards is tracked and Reject brings them back', async ({ page }) => {
  await asAdmin(page);
  await open(page, 'Cards tracked');
  const before = await els(page);
  await startDraft(page);
  await cmd(page, 'Open index cards');
  const card1 = page.getByLabel(/^Scene 1:/);
  await card1.locator('[data-tooltip="Double-click to edit heading"]').dblclick();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('EXT. BEACH - NIGHT');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  await page.getByLabel(/^Scene 2:/).getByRole('button', { name: 'Delete scene' }).click();
  await expect(page.getByRole('dialog')).toContainText('struck through');
  await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await page.waitForTimeout(600);
  await page.locator('.tab', { hasText: 'Cards' }).first().waitFor();
  await page.locator('.tab').first().click();
  await page.locator('.pm-script:visible').waitFor();
  await expect(page.locator('.pm-script:visible span.del', { hasText: 'INT. TWO - DAY' })).toHaveCount(1);
  await expect(page.locator('.pm-script:visible span.rev', { hasText: 'EXT. BEACH - NIGHT' })).toHaveCount(1);
  await page.locator('.pm-script:visible .el-action').first().click();
  await page.waitForTimeout(150);
  await reject(page);
  await expect.poll(() => els(page)).toEqual(before);
});

test('in a revision, a line whose words are all struck is not joined away', async ({ page }) => {
  await asAdmin(page);
  await open(page, 'Struck join');
  await startDraft(page);
  const bob = page.locator('.pm-script:visible .el-action').nth(1);
  await bob.click();
  await page.waitForTimeout(150);
  await page.keyboard.press('End');
  await page.keyboard.press('Shift+Home');
  await page.keyboard.press('Backspace');
  await page.waitForTimeout(300);
  await page.keyboard.press('Home');
  await page.keyboard.press('Backspace');
  await expect(page.locator('.toast', { hasText: 'not joined' })).toBeVisible();
  await reject(page);
  expect(await els(page)).toContain('scene:INT. TWO - DAY');
  expect(await els(page)).toContain('action:Bob stays put.');
});

test('a later draft that splits an earlier draft’s split line owns its split', async ({ page }) => {
  await asAdmin(page);
  await open(page, 'Two splits', 'INT. A - DAY\n\nFirst original sentence.\n');
  await startDraft(page);
  const action = page.locator('.pm-script:visible .el-action');
  await action.first().click();
  await page.waitForTimeout(150);
  await page.keyboard.press('Home');
  for (let i = 0; i < 'First '.length; i++) await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  await cmd(page, 'Start next revision color');
  await action.last().click();
  await page.waitForTimeout(150);
  await page.keyboard.press('Home');
  for (let i = 0; i < 'original '.length; i++) await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  await page.getByRole('tab', { name: 'Revisions', exact: true }).click();
  await page.getByRole('button', { name: /^Reject Pink/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Reject', exact: true }).click();
  await page.waitForTimeout(500);
  expect(await els(page)).toEqual(['scene:INT. A - DAY', 'action:First ', 'action:original sentence.']);
});

test('changing an element type in a revision is marked and rejected', async ({ page }) => {
  await asAdmin(page);
  await open(page, 'Type change', 'INT. ONE - DAY\n\nAnn types.\n\nINT. TWO - DAY\n\nBob stays.\n');
  const before = await els(page);
  await startDraft(page);
  await page.locator('.pm-script:visible .el-action').last().click();
  await page.waitForTimeout(150);
  await cmd(page, 'Element: Character');
  await expect(page.locator('.pm-script:visible .el-character.has-rev')).toHaveCount(1);
  await reject(page);
  await expect.poll(() => els(page)).toEqual(before);
});
