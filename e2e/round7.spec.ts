import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { asAdmin } from './helpers';

async function cmd(page: Page, name: string) {
  await page.keyboard.press('Control+p');
  await page.waitForTimeout(150);
  await page.keyboard.type(name);
  await page.waitForTimeout(250);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(600);
}

const els = (page: Page) => page.locator('.pm-script').evaluate((e) => [...e.querySelectorAll('.el')].map((x) => `${(x as HTMLElement).dataset.type}:${x.textContent}`));

async function revised(page: Page) {
  const r = await (await page.request.post('/api/projects', { data: { name: 'Revs undo' } })).json();
  const imp = await (await page.request.post(`/api/projects/${r.project.id}/import`, { multipart: { file: { name: 'x.fountain', mimeType: 'text/plain', buffer: Buffer.from('INT. ONE - DAY\n\nAnn types.\n\nINT. TWO - DAY\n\nB.\n') } } })).json();
  await page.goto(`/p/${r.project.id}/d/${imp.document.id}`);
  await page.locator('.pm-script:visible .el').first().waitFor();
  await page.waitForTimeout(1200);
  await page.locator('.pm-script .el-action').first().click();
  await page.waitForTimeout(150);
  await cmd(page, 'Start next revision color');
  await page.locator('.pm-script .el-action').last().click();
  await page.waitForTimeout(150);
  await page.keyboard.press('End');
  await page.keyboard.type(' Second line of revised text.');
  await page.waitForTimeout(800);
  await expect.poll(() => els(page)).toContain('action:B. Second line of revised text.');
  await expect(page.locator('.pm-script span.rev').first()).toBeVisible();
}

for (const mode of ['Reject', 'Accept'] as const) {
  test(`${mode} all revisions asks first and can be undone`, async ({ page }) => {
    await asAdmin(page);
    await revised(page);
    const before = await els(page);
    await cmd(page, `${mode} all revisions`);
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText(`${mode} `);
    // cancelling changes nothing
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect.poll(() => els(page)).toEqual(before);
    await cmd(page, `${mode} all revisions`);
    await page.getByRole('dialog').getByRole('button', { name: mode, exact: true }).click();
    if (mode === 'Reject') await expect.poll(() => els(page)).toContain('action:B.');
    else await expect.poll(() => page.locator('.pm-script span.rev').count()).toBe(0);
    await page.keyboard.press('Control+z');
    await expect.poll(() => els(page)).toEqual(before);
    // the revision marks are back too
    await expect(page.locator('.pm-script span.rev').first()).toBeVisible();
  });
}

test('no axe violations on writing goals and an empty palette search', async ({ page }) => {
  await asAdmin(page);
  await page.goto('/');
  await page.waitForTimeout(600);
  await cmd(page, 'Writing goals');
  await expect(page.getByRole('progressbar')).toBeVisible();
  let res = await new AxeBuilder({ page }).include('[role="dialog"]').analyze();
  expect(res.violations.map((v) => v.id)).toEqual([]);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+p');
  await page.keyboard.type('zzzzqq');
  await expect(page.getByText('No matches')).toBeVisible();
  res = await new AxeBuilder({ page }).include('[role="dialog"]').analyze();
  expect(res.violations.map((v) => v.id)).toEqual([]);
});
