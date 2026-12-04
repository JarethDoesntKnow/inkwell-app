import { expect, test } from '@playwright/test';
import { asAdmin, newProject, newUserContext } from './helpers';

test('demoting an editor stops writes from their open connection immediately', async ({ page, browser }) => {
  await asAdmin(page);
  await newProject(page, 'Demote');
  const projects = (await (await page.request.get('/api/projects')).json()).projects;
  const p = projects.find((x: { name: string }) => x.name === 'Demote');
  const docId = p.documents[0].id;
  const ed = await newUserContext(browser, 'Dee Editor', 'dee@example.com');
  await page.request.post(`/api/projects/${p.id}/members`, { data: { email: 'dee@example.com', role: 'editor' } });
  await ed.page.goto(`/p/${p.id}/d/${docId}`);
  await expect(ed.page.locator('.pm-script:visible')).toHaveAttribute('contenteditable', 'true', { timeout: 15000 });
  await ed.page.locator('.pm-script .el').first().click();
  await ed.page.waitForTimeout(150);
  await ed.page.keyboard.type('int. before - day');
  await expect.poll(async () => JSON.stringify((await (await page.request.get(`/api/docs/${docId}/script`)).json()).script.blocks)).toContain('int. before - day');
  const deeId = (await (await ed.page.request.get('/api/me')).json()).user.id;
  await page.request.patch(`/api/projects/${p.id}/members/${deeId}`, { data: { role: 'viewer' } });
  // the open editor locks without a reload, and any keystrokes don't reach the server
  await expect(ed.page.locator('.pm-script:visible')).toHaveAttribute('contenteditable', 'false', { timeout: 10000 });
  await ed.page.keyboard.type(' DEMOTED WRITE');
  await ed.page.waitForTimeout(1500);
  expect(JSON.stringify((await (await page.request.get(`/api/docs/${docId}/script`)).json()).script.blocks)).not.toContain('DEMOTED WRITE');
  // removing the member entirely sends them away
  await page.request.delete(`/api/projects/${p.id}/members/${deeId}`);
  await expect(ed.page).toHaveURL(/\/$/, { timeout: 10000 });
  await ed.ctx.close();
});

test('ReadAloud panel fits a phone screen', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await asAdmin(page);
  const r = await (await page.request.post('/api/projects', { data: { name: 'Phone RA' } })).json();
  await page.goto(`/p/${r.project.id}/d/${r.project.documents[0].id}`);
  await page.locator('.pm-script .el').first().click();
  await page.waitForTimeout(150);
  await page.keyboard.press('Control+Alt+r');
  const box = (await page.getByRole('dialog', { name: 'ReadAloud' }).boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(box.y + box.height).toBeLessThanOrEqual(844);
  await expect(page.getByRole('button', { name: /Play from cursor/ })).toBeInViewport();
  await ctx.close();
});
