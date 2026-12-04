import { expect, test } from '@playwright/test';
import { asAdmin, elements, newProject, newUserContext, typeLines } from './helpers';

test.describe.configure({ mode: 'serial' });

test('first-run setup, create a project and write with smart Tab/Enter', async ({ page }) => {
  await asAdmin(page);
  await newProject(page, 'E2E Feature');
  await page.locator('.pm-script .el').first().click();
  await typeLines(page, ['int. lighthouse - night', { key: 'Enter' }, 'Rain hammers the glass.', { key: 'Enter' }, 'KEEPER', { key: 'Enter' }, 'Another storm.', { key: 'Enter' }, 'MARA', { key: 'Enter' }, { key: 'Tab' }, 'softly', { key: 'Enter' }, 'You always say that.']);
  await expect.poll(() => elements(page)).toEqual(['scene: int. lighthouse - night', 'action: Rain hammers the glass.', 'character: KEEPER', 'dialogue: Another storm.', 'character: MARA', 'parenthetical: (softly)', 'dialogue: You always say that.']);
  // scene number + page view
  await expect(page.locator('.el-scene[data-scene="1"]')).toBeVisible();
  await expect(page.locator('.statusbar')).toContainText('Page 1 / 1');
  // autocomplete offers the existing character
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await page.keyboard.type('KE');
  await expect(page.locator('.ac-popup .ac-item').first()).toHaveText('KEEPER');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Fine.');
  await expect.poll(async () => (await elements(page)).slice(-2)).toEqual(["character: KEEPER", 'dialogue: Fine.']);
  // persisted on the server after reload
  await page.waitForTimeout(2000);
  await page.reload();
  await expect.poll(async () => (await elements(page)).length, { timeout: 15000 }).toBe(9);
});

test('long scripts break into pages with (MORE)/(CONT’D)', async ({ page }) => {
  await asAdmin(page);
  await newProject(page, 'E2E Pages');
  await page.locator('.pm-script .el').first().click();
  await typeLines(page, ['int. office - day', { key: 'Enter' }]);
  for (let i = 0; i < 18; i++) await typeLines(page, ['Papers everywhere. The phone rings and nobody answers it.', { key: 'Enter' }]);
  await typeLines(page, ['BOSS', { key: 'Enter' }]);
  for (let i = 0; i < 12; i++) await page.keyboard.type('I want those reports on my desk by noon. Every single one. ');
  await expect(page.locator('.pm-pb').first()).toBeVisible({ timeout: 10000 });
  await expect(page.locator('.pm-pb .pb-more')).toHaveText('(MORE)');
  await expect(page.locator('.pm-pb .pb-contd')).toHaveText("BOSS (CONT'D)");
  await expect(page.locator('.statusbar')).toContainText(/Page \d+ \/ 2/);
});

test('two users collaborate live with presence; read-only role is enforced', async ({ page, browser }) => {
  await asAdmin(page);
  await newProject(page, 'E2E Collab');
  await page.locator('.pm-script .el').first().click();
  await typeLines(page, ['int. studio - day', { key: 'Enter' }, 'Two writers, one script.']);
  // invite link with editor role
  await page.getByRole('button', { name: 'Share' }).first().click();
  await page.getByLabel('Link role').selectOption('editor');
  await page.getByRole('button', { name: 'Create & copy link' }).click();
  const link = await page.locator('code').first().innerText();
  await page.keyboard.press('Escape');
  const bob = await newUserContext(browser, 'Bob Writer', 'bob@example.com');
  await bob.page.goto(link);
  await bob.page.getByRole('button', { name: 'Join project' }).click();
  await bob.page.locator('.tree-item', { hasText: 'E2E Collab' }).first().click();
  await expect(bob.page.locator('.pm-script')).toContainText('Two writers, one script.', { timeout: 15000 });
  // Bob types, Ada sees it
  await bob.page.locator('.pm-script .el-action').click();
  await bob.page.keyboard.press('End');
  await bob.page.keyboard.type(' Bob was here.');
  await expect(page.locator('.pm-script')).toContainText('Bob was here.', { timeout: 10000 });
  // presence: Ada sees Bob's caret label and avatar
  await expect(page.locator('.collab-label', { hasText: 'Bob Writer' })).toBeVisible({ timeout: 10000 });
  await expect(page.locator('.statusbar')).toContainText('1 here');
  // demote Bob to read-only: his editor becomes non-editable after reconnect
  await page.getByRole('button', { name: 'Share' }).first().click();
  await page.getByLabel('Role for Bob Writer').selectOption('viewer');
  await page.keyboard.press('Escape');
  await bob.page.reload();
  await expect(bob.page.locator('.readonly-banner')).toBeVisible({ timeout: 15000 });
  await expect(bob.page.locator('.pm-script')).toHaveAttribute('contenteditable', 'false');
  await bob.ctx.close();
});

test('offline edits are kept locally and sync on reconnect', async ({ page, browser }) => {
  await asAdmin(page);
  await newProject(page, 'E2E Offline');
  await page.locator('.pm-script .el').first().click();
  await typeLines(page, ['ext. desert - day', { key: 'Enter' }, 'Sand.']);
  await expect(page.getByText('Saved & synced')).toBeVisible({ timeout: 10000 });
  const url = page.url();
  await page.context().setOffline(true);
  await expect(page.locator('.statusbar')).toContainText(/Offline/, { timeout: 15000 });
  await page.keyboard.type(' Written while offline.');
  await page.waitForTimeout(500);
  await page.context().setOffline(false);
  await expect(page.getByText('Saved & synced')).toBeVisible({ timeout: 20000 });
  // a second browser sees the offline edit
  const ctx2 = await browser.newContext();
  const p2 = await ctx2.newPage();
  await p2.goto('/login');
  await p2.getByLabel('Email').fill('ada@example.com');
  await p2.getByLabel('Password').fill('password123');
  await p2.getByRole('button', { name: 'Sign in' }).click();
  await expect(p2.getByRole('navigation', { name: 'Ribbon' })).toBeVisible();
  await p2.goto(url);
  await expect(p2.locator('.pm-script')).toContainText('Written while offline.', { timeout: 15000 });
  await ctx2.close();
});

test('export Fountain and PDF, and the production breakdown', async ({ page }) => {
  await asAdmin(page);
  await newProject(page, 'E2E Export');
  await page.locator('.pm-script .el').first().click();
  await typeLines(page, ['int. kitchen - night', { key: 'Enter' }, 'She lifts a red umbrella.', { key: 'Enter' }, 'MAYA', { key: 'Enter' }, 'Rain again.']);
  await page.keyboard.press('Control+Alt+e');
  await page.getByRole('radio', { name: /Fountain/ }).click();
  const [fountain] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export', exact: true }).click()]);
  const text = await (await fountain.createReadStream()).toArray().then((c) => Buffer.concat(c).toString());
  expect(text).toContain('INT. KITCHEN - NIGHT');
  expect(text).toContain('MAYA\nRain again.');
  await page.keyboard.press('Control+Alt+e');
  await page.getByRole('radio', { name: /^PDF/ }).click();
  await page.getByPlaceholder('e.g. Jane Producer, Studio Reader').fill('Jane Producer');
  const [pdf] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export', exact: true }).click()]);
  expect(pdf.suggestedFilename()).toMatch(/Jane Producer\.pdf$/);
  const bytes = Buffer.concat(await (await pdf.createReadStream()).toArray());
  expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
  // tag a prop and see it in the breakdown
  await page.locator('.el-action').first().evaluate((el) => {
    const t = el.firstChild!;
    const s = t.textContent!.indexOf('red umbrella');
    const r = document.createRange();
    r.setStart(t, s);
    r.setEnd(t, s + 12);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(r);
  });
  await page.keyboard.press('Control+Alt+g');
  await expect(page.locator('#tag-name-input')).toHaveValue('Red umbrella');
  await page.getByLabel('Tag category').selectOption('Props');
  await page.getByRole('button', { name: 'Add & apply' }).click();
  await page.keyboard.press('Control+Alt+k');
  await expect(page.locator('.card', { hasText: 'Red umbrella' })).toBeVisible();
  await expect(page.locator('.card', { hasText: 'MAYA' })).toBeVisible();
});
