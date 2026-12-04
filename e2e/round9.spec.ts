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

const els = (page: Page) => page.locator('.pm-script:visible').evaluate((e) => [...e.querySelectorAll('.el')].map((x) => `${(x as HTMLElement).dataset.type}:${[...x.childNodes].filter((n) => !(n as HTMLElement).classList?.contains('pm-pb')).map((n) => n.textContent).join('')}`));
const visible = (page: Page) => page.locator('.pm-script:visible').evaluate((e) => [...e.querySelectorAll('.el')].map((x) => {
  const c = x.cloneNode(true) as HTMLElement;
  c.querySelectorAll('.del').forEach((d) => d.remove());
  return `${(x as HTMLElement).dataset.type}:${c.textContent}`;
}));

async function open(page: Page, name: string, src: string) {
  const r = await (await page.request.post('/api/projects', { data: { name } })).json();
  const imp = await (await page.request.post(`/api/projects/${r.project.id}/import`, { multipart: { file: { name: 'x.fountain', mimeType: 'text/plain', buffer: Buffer.from(src) } } })).json();
  await page.goto(`/p/${r.project.id}/d/${imp.document.id}`);
  await page.locator('.pm-script:visible .el').first().waitFor();
  await page.waitForTimeout(1200);
  await page.locator('.pm-script:visible .el-action').first().click();
  await page.waitForTimeout(150);
  await cmd(page, 'Start next revision color');
  return { pid: r.project.id as string, docId: imp.document.id as string };
}

async function rejectAll(page: Page) {
  await cmd(page, 'Reject all revisions');
  await page.getByRole('dialog').getByRole('button', { name: 'Reject', exact: true }).click();
  await page.waitForTimeout(500);
}

test('in a revision, Replace all and cut strike the original words, and Reject brings them back', async ({ page }) => {
  await asAdmin(page);
  await open(page, 'Track replace', 'INT. ONE - DAY\n\nAnn types to Bob.\n\nINT. TWO - DAY\n\nBob stays put. Here is more.\n');
  const before = await els(page);
  await page.locator('.pm-script:visible .el-action').first().click();
  await page.keyboard.press('Control+h');
  await page.getByLabel('Find', { exact: true }).fill('Bob');
  await page.getByLabel('Replace with').fill('Robert');
  await page.getByRole('button', { name: /Replace all/ }).click();
  await page.waitForTimeout(500);
  await page.keyboard.press('Escape');
  await expect.poll(() => visible(page)).toContain('action:Ann types to Robert.');
  await expect(page.locator('.pm-script span.del', { hasText: 'Bob' })).toHaveCount(2);
  // cut " Here is more."
  const last = page.locator('.pm-script:visible .el-action').last();
  await last.click();
  await page.waitForTimeout(150);
  await page.keyboard.press('End');
  for (let i = 0; i < ' Here is more.'.length; i++) await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Control+x');
  await page.waitForTimeout(400);
  await expect(page.locator('.pm-script span.del', { hasText: 'Here is more.' })).toHaveCount(1);
  await rejectAll(page);
  await expect.poll(() => els(page)).toEqual(before);
});

test('in a revision, deleting across lines strikes text and keeps the lines; Enter splits are undone by Reject', async ({ page }) => {
  await asAdmin(page);
  await open(page, 'Track lines', 'INT. THREE - DAY\n\nCarl acts here.\n\nINT. FOUR - DAY\n\nAnn types a long line here.\n');
  const before = await els(page);
  // select from after "Carl " into the next heading
  await page.locator('.pm-script:visible .el-action').first().click();
  await page.waitForTimeout(150);
  await page.keyboard.press('Home');
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Backspace');
  await page.waitForTimeout(400);
  expect((await els(page)).filter((l) => l.startsWith('scene:'))).toHaveLength(2);
  expect(await page.locator('.pm-script span.del').count()).toBeGreaterThan(0);
  // split an original line with Enter
  const ann = page.locator('.pm-script:visible .el-action').last();
  await ann.click();
  await page.waitForTimeout(150);
  await page.keyboard.press('Home');
  for (let i = 0; i < 'Ann types'.length; i++) await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  expect(await visible(page)).toContain('action:Ann types');
  await rejectAll(page);
  await expect.poll(() => els(page)).toEqual(before);
});

test('in a revision, joining two lines that both have original words is refused with a message', async ({ page }) => {
  await asAdmin(page);
  await open(page, 'Track join', 'INT. ONE - DAY\n\nFirst line.\n\nSecond line.\n');
  const before = await els(page);
  await page.locator('.pm-script:visible .el-action').last().click();
  await page.waitForTimeout(150);
  await page.keyboard.press('Home');
  await page.keyboard.press('Backspace');
  await expect(page.locator('.toast', { hasText: 'not joined' })).toBeVisible();
  expect(await els(page)).toEqual(before);
});

test('accepting an earlier draft accepts its words even where a later draft struck them', async ({ page }) => {
  await asAdmin(page);
  await open(page, 'Two drafts accept', 'INT. A - DAY\n\nStart.\n');
  await page.locator('.pm-script:visible .el-action').first().click();
  await page.waitForTimeout(150);
  await page.keyboard.press('End');
  await page.keyboard.type(' Blue words here.');
  await page.waitForTimeout(500);
  await cmd(page, 'Start next revision color');
  await page.locator('.pm-script:visible .el-action').first().click();
  await page.waitForTimeout(150);
  await page.keyboard.press('End');
  for (let i = 0; i < 6; i++) await page.keyboard.press('Backspace');
  await page.waitForTimeout(400);
  await page.getByRole('tab', { name: 'Revisions', exact: true }).click();
  await page.getByRole('button', { name: /^Accept Blue/ }).click();
  await expect(page.getByRole('dialog')).toContainText('2');
  await page.getByRole('dialog').getByRole('button', { name: 'Accept', exact: true }).click();
  await page.waitForTimeout(400);
  await expect(page.locator('.pm-script span.rev')).toHaveCount(0);
  await page.getByRole('button', { name: /^Reject Pink/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Reject', exact: true }).click();
  await page.waitForTimeout(400);
  await expect(page.locator('.pm-script span.rev, .pm-script span.del')).toHaveCount(0);
  expect(await els(page)).toContain('action:Start. Blue words here.');
});

test('revoking revision-admin while the confirmation is open stops the decision', async ({ page, browser }) => {
  await asAdmin(page);
  const { pid, docId } = await open(page, 'Revoke pending', 'INT. A - DAY\n\nStart.\n');
  await page.locator('.pm-script:visible .el-action').first().click();
  await page.waitForTimeout(150);
  await page.keyboard.press('End');
  await page.keyboard.type(' Owner revised text.');
  await page.waitForTimeout(800);
  const ray = await newUserContext(browser, 'Ray Editor', 'ray@example.com');
  await page.request.post(`/api/projects/${pid}/members`, { data: { email: 'ray@example.com', role: 'editor' } });
  const rayId = (await (await ray.page.request.get('/api/me')).json()).user.id;
  await page.request.patch(`/api/projects/${pid}/members/${rayId}`, { data: { revisionAdmin: true } });
  await ray.page.goto(`/p/${pid}/d/${docId}`);
  await ray.page.locator('.pm-script:visible .el').first().waitFor();
  await ray.page.waitForTimeout(1200);
  await ray.page.locator('.pm-script:visible .el-action').first().click();
  await ray.page.waitForTimeout(150);
  await cmd(ray.page, 'Reject all revisions');
  await expect(ray.page.getByRole('dialog')).toBeVisible();
  await page.request.patch(`/api/projects/${pid}/members/${rayId}`, { data: { revisionAdmin: false } });
  // the dialog closes when the permission goes
  await expect(ray.page.getByRole('dialog')).toHaveCount(0, { timeout: 10000 });
  await ray.page.waitForTimeout(800);
  expect(JSON.stringify((await (await page.request.get(`/api/docs/${docId}/script`)).json()).script.blocks)).toContain('Owner revised text.');
  await ray.ctx.close();
});
