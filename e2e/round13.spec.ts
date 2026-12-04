import { expect, test, type Page } from '@playwright/test';
import { asAdmin, newUserContext } from './helpers';

async function cmd(page: Page, name: string) {
  await page.keyboard.press('Control+p');
  await page.waitForTimeout(150);
  await page.keyboard.type(name);
  await page.waitForTimeout(250);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(700);
}

test('locked pages keep their numbers when a scene across a page break is cut in a revision', async ({ page }) => {
  await asAdmin(page);
  // scenes long enough that some run across page breaks
  const scenes = Array.from({ length: 12 }, (_, i) => `INT. ROOM ${i + 1} - DAY\n\n${Array.from({ length: 6 }, () => 'A line of action that takes up some space on the page, and then a little more.').join('\n\n')}\n`).join('\n');
  const r = await (await page.request.post('/api/projects', { data: { name: 'Locked cut' } })).json();
  const imp = await (await page.request.post(`/api/projects/${r.project.id}/import`, { multipart: { file: { name: 'x.fountain', mimeType: 'text/plain', buffer: Buffer.from(scenes) } } })).json();
  await page.goto(`/p/${r.project.id}/d/${imp.document.id}`);
  await page.locator('.pm-script:visible .el').first().waitFor();
  await page.waitForTimeout(1500);
  const labels = () => page.locator('.pm-script:visible .pb-num').allInnerTexts();
  await page.locator('.pm-script:visible .el-action').first().click();
  await page.waitForTimeout(150);
  await cmd(page, 'Lock pages');
  await cmd(page, 'Start next revision color');
  const before = await labels();
  expect(before.length).toBeGreaterThan(2);
  // find a scene whose lines span the second page break and omit it
  const sceneAcross = await page.locator('.pm-script:visible').evaluate((root) => {
    const els = [...root.querySelectorAll('.el, .pm-pb')];
    let lastScene = -1;
    let breaks = 0;
    for (let i = 0; i < els.length; i++) {
      const e = els[i] as HTMLElement;
      if (e.classList.contains('pm-pb') || e.querySelector('.pm-pb')) breaks++;
      if (e.classList.contains('el-scene')) lastScene = [...root.querySelectorAll('.el-scene')].indexOf(e);
      if (breaks === 2) return lastScene;
    }
    return -1;
  });
  expect(sceneAcross).toBeGreaterThanOrEqual(0);
  await page.locator('.pm-script:visible .el-scene').nth(sceneAcross).click();
  await page.waitForTimeout(150);
  await page.keyboard.press('ArrowDown');
  await cmd(page, 'Omit scene');
  await page.waitForTimeout(1200);
  const after = await labels();
  expect(after.join(' ')).not.toMatch(/\dA\./);
  expect(after.slice(0, before.length)).toEqual(before.slice(0, after.length));
});

test('someone who just joined through an invite link can be @mentioned straight away', async ({ page, browser }) => {
  await asAdmin(page);
  const r = await (await page.request.post('/api/projects', { data: { name: 'Mention join' } })).json();
  const docId = r.project.documents[0].id;
  await page.goto(`/p/${r.project.id}/d/${docId}`);
  await page.locator('.pm-script:visible .el').first().waitFor();
  await page.waitForTimeout(1000);
  const inv = await (await page.request.post(`/api/projects/${r.project.id}/invites`, { data: { role: 'editor' } })).json();
  const bob = await newUserContext(browser, 'Bob Writer', 'bob.writer@example.com');
  await bob.page.request.post(`/api/invites/${inv.token}/accept`);
  // without reloading, Ada mentions Bob in chat
  await page.getByRole('tab', { name: 'Chat', exact: true }).click();
  const box = page.getByLabel(/message/i).first();
  await box.click();
  await page.keyboard.type('@Bob Writer can we trim this speech?');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await (await bob.page.request.get('/api/notifications')).json()).notifications.length, { timeout: 10000 }).toBeGreaterThan(0);
  await bob.ctx.close();
});

test('an omitted heading kept in a revision reads "OMITTED" then the struck heading', async ({ page }) => {
  await asAdmin(page);
  const r = await (await page.request.post('/api/projects', { data: { name: 'Omit label' } })).json();
  const imp = await (await page.request.post(`/api/projects/${r.project.id}/import`, { multipart: { file: { name: 'x.fountain', mimeType: 'text/plain', buffer: Buffer.from('INT. TERMINAL - NIGHT\n\nRain.\n\nINT. GATE - NIGHT\n\nWait.\n') } } })).json();
  await page.goto(`/p/${r.project.id}/d/${imp.document.id}`);
  await page.locator('.pm-script:visible .el').first().waitFor();
  await page.waitForTimeout(1000);
  await page.locator('.pm-script:visible .el-action').first().click();
  await page.waitForTimeout(150);
  await cmd(page, 'Lock scene numbers');
  await cmd(page, 'Start next revision color');
  await page.locator('.pm-script:visible .el-action').first().click();
  await page.waitForTimeout(150);
  await cmd(page, 'Omit scene');
  const om = page.locator('.pm-script:visible .el.omitted');
  const gap = await om.locator('.omitted-label').evaluate((el) => parseFloat(getComputedStyle(el).marginRight));
  expect(gap).toBeGreaterThan(0);
  expect(await om.evaluate((el) => getComputedStyle(el).textDecorationLine)).toContain('line-through');
});
