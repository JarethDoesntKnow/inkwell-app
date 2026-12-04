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

const els = (page: Page) => page.locator('.pm-script:visible').evaluate((e) => [...e.querySelectorAll('.el')].map((x) => `${(x as HTMLElement).dataset.type}:${[...x.childNodes].filter((n) => !(n as HTMLElement).classList?.contains('pm-pb') && !(n as HTMLElement).classList?.contains('omitted-label')).map((n) => n.textContent).join('')}`));
const SRC = 'INT. ONE - DAY\n\nAnn types.\n\nINT. TWO - DAY\n\nBob stays put.\n\nINT. THREE - DAY\n\nCarl acts.\n';

async function open(page: Page, name: string) {
  const r = await (await page.request.post('/api/projects', { data: { name } })).json();
  const imp = await (await page.request.post(`/api/projects/${r.project.id}/import`, { multipart: { file: { name: 'x.fountain', mimeType: 'text/plain', buffer: Buffer.from(SRC) } } })).json();
  await page.goto(`/p/${r.project.id}/d/${imp.document.id}`);
  await page.locator('.pm-script:visible .el').first().waitFor();
  await page.waitForTimeout(1200);
  const before = await els(page);
  await page.locator('.pm-script:visible .el-action').first().click();
  await page.waitForTimeout(150);
  await cmd(page, 'Start next revision color');
  return before;
}
async function rejectAll(page: Page) {
  await page.locator('.pm-script:visible .el-action').first().click();
  await page.waitForTimeout(150);
  await cmd(page, 'Reject all revisions');
  await page.getByRole('dialog').getByRole('button', { name: 'Reject', exact: true }).click();
  await page.waitForTimeout(700);
}

test('a scene added from Cards in a revision is removed by Reject', async ({ page }) => {
  await asAdmin(page);
  const before = await open(page, 'Cards add');
  await cmd(page, 'Open index cards');
  await page.getByRole('button', { name: /^Add scene/ }).click();
  await page.waitForTimeout(600);
  await page.locator('.tab').first().click();
  await page.locator('.pm-script:visible').waitFor();
  await expect(page.locator('.pm-script:visible .el-scene span.rev')).toHaveCount(1);
  await rejectAll(page);
  await expect.poll(() => els(page)).toEqual(before);
});

test('reverting a line to before the revision leaves the original words untouched', async ({ page }) => {
  await asAdmin(page);
  const before = await open(page, 'Line revert');
  const bob = page.locator('.pm-script:visible .el-action').nth(1);
  await bob.click();
  await page.waitForTimeout(150);
  await page.keyboard.press('End');
  await page.keyboard.type(' Then leaves.');
  await page.waitForTimeout(2500);
  await cmd(page, 'Revert line to a previous draft');
  const card = page.getByRole('dialog').locator('.card').filter({ has: page.locator('.mono', { hasText: /^Bob stays put\.$/ }) }).first();
  await card.getByRole('button', { name: 'Revert' }).click();
  await page.waitForTimeout(500);
  await expect(page.locator('.pm-script:visible .el-action').nth(1)).toHaveText('Bob stays put.');
  await expect(page.locator('.pm-script:visible .el-action').nth(1).locator('span.rev, span.del')).toHaveCount(0);
  // the line is the original again: nothing is left to reject
  await expect.poll(() => els(page)).toEqual(before);
});

test('an A/V row inserted in a revision is removed by Reject', async ({ page }) => {
  await asAdmin(page);
  const before = await open(page, 'AV reject');
  await page.locator('.pm-script:visible .el-action').last().click();
  await page.waitForTimeout(150);
  await page.keyboard.press('End');
  await cmd(page, 'Insert A/V row');
  await page.keyboard.type('Wide shot.');
  await page.waitForTimeout(500);
  await rejectAll(page);
  await expect.poll(() => els(page)).toEqual(before);
});

test('Omit Scene in a revision is marked and Reject brings the scene back', async ({ page }) => {
  await asAdmin(page);
  const before = await open(page, 'Omit reject');
  await page.locator('.pm-script:visible .el-action').nth(1).click();
  await page.waitForTimeout(150);
  await cmd(page, 'Omit scene');
  await expect(page.locator('.pm-script:visible .el.omitted.has-rev')).toHaveCount(1);
  await rejectAll(page);
  await expect.poll(() => els(page)).toEqual(before);
  await expect(page.locator('.pm-script:visible .el.omitted')).toHaveCount(0);
});
