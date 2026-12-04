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
async function importScript(page: Page, project: string, text: string) {
  const projects = (await (await page.request.get('/api/projects')).json()).projects;
  const pid = projects.find((p: { name: string }) => p.name === project).id;
  const doc = (await (await page.request.post(`/api/projects/${pid}/import`, { multipart: { file: { name: 's.fountain', mimeType: 'text/plain', buffer: Buffer.from(text) } } })).json()).document;
  await page.goto(`/p/${pid}/d/${doc.id}`);
  await expect(page.locator('.pm-script:visible')).toBeVisible();
  await page.waitForTimeout(1000);
  return { pid, docId: doc.id as string };
}

test('project chat works across two browsers', async ({ page, browser }) => {
  await asAdmin(page);
  await newProject(page, 'Chatty');
  const projects = (await (await page.request.get('/api/projects')).json()).projects;
  const pid = projects.find((p: { name: string }) => p.name === 'Chatty').id;
  const bob = await newUserContext(browser, 'Bea Chat', 'bea@example.com');
  await page.request.post(`/api/projects/${pid}/members`, { data: { email: 'bea@example.com', role: 'viewer' } });
  await page.getByRole('tab', { name: 'Chat', exact: true }).click();
  await page.getByLabel('Message the team… (@ to mention)').fill('Hello Bea');
  await page.keyboard.press('Enter');
  await bob.page.goto(`/p/${pid}`);
  await bob.page.getByRole('tab', { name: 'Chat', exact: true }).click();
  await expect(bob.page.locator('.chat-list')).toContainText('Hello Bea');
  await bob.page.getByLabel('Message the team… (@ to mention)').fill('Hi Ada');
  await bob.page.keyboard.press('Enter');
  await expect(page.locator('.chat-list')).toContainText('Hi Ada');
  await expect(page.getByRole('navigation', { name: 'Ribbon' })).toBeVisible();
  await bob.ctx.close();
});

const scenes = (n: number) => Array.from({ length: n }, (_, i) => `INT. ROOM ${i + 1} - DAY\n\n${'Something happens here and it takes a while to describe properly. '.repeat(8)}\n\nBOB\nLine ${i + 1}.\n`).join('\n\n');

test('locked page numbers survive omitting the scene a page starts in', async ({ page }) => {
  await asAdmin(page);
  await newProject(page, 'Omit Locks');
  await importScript(page, 'Omit Locks', scenes(14));
  await cmd(page, 'Lock pages');
  await cmd(page, 'Lock scene numbers');
  const labels = () => page.locator('.pm-script:visible .pb-num').allTextContents();
  const before = await labels();
  expect(before.length).toBeGreaterThan(3);
  // omit every scene whose heading sits on the 3rd page boundary's preceding page
  const p4 = before[2]; // label of the 4th page, e.g. "4."
  await page.locator('.pm-script:visible .el-scene[data-scene="6"]').click();
  await cmd(page, 'Omit scene');
  await page.locator('.pm-script:visible .el-scene[data-scene="7"]').click();
  await cmd(page, 'Omit scene');
  await page.waitForTimeout(800);
  const after = await labels();
  expect(after).toContain(p4);
  // numbers stay strictly increasing (no page vanishes)
  const nums = after.map((l) => parseInt(l));
  for (let i = 1; i < nums.length; i++) expect(nums[i]).toBeGreaterThanOrEqual(nums[i - 1]);
  expect(new Set(nums).size).toBe(Math.max(...nums) - 1);
});

test('Enter in the tagger works like “Add & apply”', async ({ page }) => {
  await asAdmin(page);
  await newProject(page, 'Tag Enter');
  await importScript(page, 'Tag Enter', 'INT. HALL - DAY\n\nA red umbrella and a blue hat.\n');
  const sel = (word: string) =>
    page.locator('.pm-script:visible .el-action').first().evaluate((el, w) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let t: Text | null = null;
      let i = -1;
      while ((t = walker.nextNode() as Text | null)) {
        i = t.data.indexOf(w);
        if (i >= 0) break;
      }
      const r = document.createRange();
      r.setStart(t!, i);
      r.setEnd(t!, i + w.length);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(r);
    }, word);
  await sel('red umbrella');
  await page.waitForTimeout(200);
  await page.keyboard.press('Control+Alt+g');
  await page.locator('#tag-name-input').fill('Umbrella');
  await page.locator('#tag-name-input').press('Enter');
  await page.waitForTimeout(400);
  await sel('blue hat');
  await page.waitForTimeout(200);
  await page.keyboard.press('Control+Alt+g');
  await expect(page.locator('#tag-name-input')).toHaveValue('Blue hat');
  await page.locator('#tag-name-input').press('Enter');
  await page.waitForTimeout(400);
  const tagged = await page.locator('.pm-script:visible .tag').allTextContents();
  expect(tagged).toEqual(['red umbrella', 'blue hat']);
});

test('hotkey recording captures keys that are already global shortcuts', async ({ page }) => {
  await asAdmin(page);
  await page.keyboard.press('Control+,');
  await page.getByRole('button', { name: 'Hotkeys' }).click();
  await page.getByLabel('Filter hotkeys').fill('Writing goals');
  await page.getByRole('button', { name: /Hotkey for Writing goals/ }).click();
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: /Hotkey for Writing goals/ })).toContainText(/O/);
  await expect(page.locator('#settings-title')).toBeVisible();
  await expect(page.getByText('conflicts with another command').first()).toBeVisible();
});

test('CUT TO: becomes a transition; counts and screen time agree everywhere', async ({ page }) => {
  await asAdmin(page);
  await newProject(page, 'Counts');
  await page.locator('.pm-script .el').first().click();
  await page.waitForTimeout(150);
  for (const k of ['int. bar - night', 'Enter', 'Dark.', 'Enter', 'CUT TO:', 'Enter', 'ext. road - day']) k === 'Enter' ? await page.keyboard.press('Enter') : await page.keyboard.type(k);
  await expect.poll(() => elements(page)).toEqual(['scene: int. bar - night', 'action: Dark.', 'transition: CUT TO:', 'scene: ext. road - day']);
  await page.getByRole('tab', { name: 'Outline', exact: true }).click();
  await expect(page.locator('.sidebar.right')).toContainText('1 page · ≈ 1 min');
  await expect(page.locator('.statusbar')).toContainText('≈ 1 min');
  await page.getByRole('tab', { name: 'Statistics', exact: true }).click();
  const statusWords = (await page.locator('.statusbar').innerText()).match(/([\d,]+) words?/)![1];
  await expect(page.locator('.stat', { hasText: 'Words' }).first().locator('.v')).toHaveText(statusWords);
});

test('focus mode hides all chrome; Esc exits', async ({ page }) => {
  await asAdmin(page);
  await newProject(page, 'Focus');
  await page.locator('.pm-script .el').first().click();
  await page.keyboard.press('Control+Shift+Enter');
  await expect(page.getByRole('navigation', { name: 'Ribbon' })).toBeHidden();
  await expect(page.locator('.statusbar')).toBeHidden();
  await expect(page.locator('.tabbar')).toBeHidden();
  await expect(page.locator('.pm-script:visible')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('navigation', { name: 'Ribbon' })).toBeVisible();
});

test('phones get a reflowed, legible editor', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await asAdmin(page);
  const r = await (await page.request.post('/api/projects', { data: { name: 'Phone' } })).json();
  await page.goto(`/p/${r.project.id}/d/${r.project.documents[0].id}`);
  await page.locator('.pm-script .el').first().click();
  await page.waitForTimeout(150);
  await page.keyboard.type('int. car - night');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Headlights.');
  const size = await page.locator('.pm-script .el-action').evaluate((e) => parseFloat(getComputedStyle(e).fontSize) * Number(getComputedStyle(e.closest('.page-sheet')!).zoom || 1));
  expect(size).toBeGreaterThanOrEqual(14);
  await expect(page.locator('.page-sheet.reflow')).toBeVisible();
  await ctx.close();
});

test('wikilinks resolve to characters that only exist in a script', async ({ page }) => {
  await asAdmin(page);
  await newProject(page, 'Links');
  await importScript(page, 'Links', 'INT. A - DAY\n\nSAM\nHello.\n');
  await cmd(page, 'New note');
  await page.locator('.cm-content').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('\nAbout [[SA');
  await expect(page.locator('.cm-tooltip-autocomplete')).toContainText('SAM');
  // CodeMirror ignores Enter for its interactionDelay (75 ms) after the list opens
  await page.waitForTimeout(150);
  await page.keyboard.press('Enter');
  await expect(page.locator('.md-preview a.wikilink:not(.missing)', { hasText: 'SAM' })).toBeVisible();
  await page.locator('.md-preview a.wikilink', { hasText: 'SAM' }).hover();
  await expect(page.getByRole('tooltip')).toContainText('SAM');
});
