import { test, expect, type Page } from '@playwright/test';
import { asAdmin, newUserContext } from './helpers';

const SCRIPT = `INT. KITCHEN - NIGHT

Maya grabs a red umbrella and her leather jacket.

MAYA
Where are the keys?

EXT. STREET - DAY

The old man opens the umbrella. A police car speeds past.

INT. GARAGE - NIGHT

Jonas waits by the car.
`;

async function fixture(page: Page, text = SCRIPT) {
  await asAdmin(page);
  const { project } = await (await page.request.post('/api/projects', { data: { name: `Breakdown ${Date.now()}-${Math.random().toString(36).slice(2, 6)}` } })).json();
  const imp = await (await page.request.post(`/api/projects/${project.id}/import`, { multipart: { file: { name: 'Feature.fountain', mimeType: 'text/plain', buffer: Buffer.from(text) } } })).json();
  await page.goto(`/p/${project.id}/d/${imp.document.id}`);
  // builder: a script without scenes passes the count check before the editor has loaded; wait for its text too.
  if (!(text.match(/^(INT|EXT)\./gm) || []).length) await expect(page.locator('.pm-script:visible')).toContainText(text.trim().split('\n')[0].slice(0, 20));
  await expect(page.locator('.pm-script:visible .el-scene')).toHaveCount((text.match(/^(INT|EXT)\./gm) || []).length);
  return { projectId: project.id as string, docId: imp.document.id as string };
}

async function cmd(page: Page, name: string) {
  await page.keyboard.press('Control+p');
  await page.getByRole('dialog').getByRole('combobox').or(page.getByRole('dialog').getByRole('textbox')).first().fill(name);
  await page.keyboard.press('Enter');
}

/** Select a phrase in the visible script, the way a mouse drag would. */
async function select(page: Page, phrase: string, nth = 0) {
  await page.locator('.pm-script:visible').evaluate(
    (root, { phrase, nth }) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let seen = 0;
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const i = n.textContent!.indexOf(phrase);
        if (i < 0 || seen++ < nth) continue;
        (root as HTMLElement).focus();
        const r = document.createRange();
        r.setStart(n, i);
        r.setEnd(n, i + phrase.length);
        const s = getSelection()!;
        s.removeAllRanges();
        s.addRange(r);
        return;
      }
      throw new Error(`phrase not found: ${phrase}`);
    },
    { phrase, nth },
  );
}

async function tag(page: Page, phrase: string, category: string, name?: string, nth = 0) {
  await select(page, phrase, nth);
  const bubble = page.getByRole('dialog', { name: 'Breakdown tagger' });
  await expect(bubble).toBeVisible();
  if (name) await bubble.getByLabel('Element name').fill(name);
  await bubble.getByRole('button', { name: `Tag as ${category}`, exact: true }).click();
}

/** Breakdown mode is a saved preference, so it may already be on from an earlier session. */
async function breakdownMode(page: Page, want = true) {
  const on = page.getByRole('button', { name: /Breakdown mode/ });
  await page.waitForTimeout(400);
  if ((await on.isVisible()) !== want) await cmd(page, 'Toggle breakdown mode');
  await expect(on).toHaveCount(want ? 1 : 0);
  await expect(page.locator('.modal')).toHaveCount(0);
  await page.locator('.pm-script:visible').focus();
}
const openBreakdown = (page: Page) => page.keyboard.press('Control+Alt+k');
const sceneRow = (page: Page, text: string) => page.getByRole('navigation', { name: 'Scenes' }).getByRole('button').filter({ hasText: text });
const csv = async (page: Page, docId: string, kind = 'scenes.csv') => (await page.request.get(`/api/docs/${docId}/breakdown/${kind}`)).text();


test('QA tagging supports undo redo and offline reconnect', async ({ page, context }) => {
  const { docId } = await fixture(page);
  await breakdownMode(page);
  await tag(page, 'red umbrella', 'Props');
  await page.locator('.pm-script:visible').focus();
  await page.keyboard.press('Control+z');
  await expect(page.locator('.pm-script:visible .tag')).toHaveCount(0);
  await page.keyboard.press('Control+Shift+z');
  await expect(page.locator('.pm-script:visible .tag')).toHaveText('red umbrella');
  // builder: Wait for offline precaching before requesting the lazy Breakdown view.
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), { timeout: 15_000 }).toBe(true);
  await context.setOffline(true);
  await openBreakdown(page);
  const sheet = page.getByRole('article', { name: 'Breakdown sheet for scene 1' });
  await sheet.getByLabel('Element to add to this scene').fill('Offline kettle');
  await sheet.getByRole('button', {name: 'Add', exact:true}).click();
  await expect(sheet).toContainText('Offline kettle');
  await context.setOffline(false);
  await expect.poll(() => csv(page, docId), {timeout:15000}).toContain('Offline kettle');
  await page.reload();
  await openBreakdown(page);
  await expect(sheet).toContainText('Offline kettle');
});

test('QA two editors concurrently add elements and a script edit reaches both sheets', async ({ page, browser }) => {
  const { projectId, docId } = await fixture(page);
  const email = `qa-editor-${Date.now()}@example.com`;
  const { ctx, page: other } = await newUserContext(browser, 'QA Editor', email);
  await page.request.post(`/api/projects/${projectId}/members`, { data: {email, role:'editor'} });
  await other.goto(`/p/${projectId}/d/${docId}`);
  await expect(other.locator('.pm-script:visible .el-scene')).toHaveCount(3);
  await openBreakdown(page); await openBreakdown(other);
  const a = page.getByRole('article', {name:'Breakdown sheet for scene 1'});
  const b = other.getByRole('article', {name:'Breakdown sheet for scene 1'});
  await a.getByLabel('Element to add to this scene').fill('Lamp from A');
  await b.getByLabel('Element to add to this scene').fill('Rug from B');
  await Promise.all([a.getByRole('button',{name:'Add',exact:true}).click(), b.getByRole('button',{name:'Add',exact:true}).click()]);
  await expect(a).toContainText('Rug from B'); await expect(b).toContainText('Lamp from A');
  await page.waitForTimeout(1500);
  await page.getByRole('tab',{name:'Feature',exact:true}).first().click();
  await page.locator('.pm-script:visible .el-action').first().click();
  await page.keyboard.press('End'); await page.keyboard.type(' A new production detail.');
  await expect(b.getByRole('alert')).toContainText('text edited');
  await ctx.close();
});

test('QA desktop themes and mobile sheet remain usable', async ({ page }, testInfo) => {
  await fixture(page); await openBreakdown(page);
  const sheet = page.getByRole('article', {name:'Breakdown sheet for scene 1'});
  await expect(sheet).toBeVisible();
  for (const theme of ['dark','light']) {
    await page.evaluate(theme => document.documentElement.setAttribute('data-theme',theme),theme);
    await page.screenshot({path:testInfo.outputPath(`desktop-${theme}.png`),fullPage:true});
  }
  await page.setViewportSize({width:390,height:844});
  await page.screenshot({path:testInfo.outputPath('mobile.png'),fullPage:true});
  await sheet.getByLabel('Notes for this scene').scrollIntoViewIfNeeded();
  await expect(sheet.getByLabel('Notes for this scene')).toBeInViewport();
  await sheet.getByLabel('Element to add to this scene').fill('Mobile kettle');
  await sheet.getByRole('button',{name:'Add',exact:true}).click();
  await expect(sheet).toContainText('Mobile kettle');
});

test('QA tagging in revision mode does not add revision insertions or deletions', async ({ page }) => {
  await fixture(page); await breakdownMode(page);
  await cmd(page, 'Start next revision color');
  const before = await page.locator('.pm-script:visible').evaluate(e => ({del:e.querySelectorAll('del,.rev-del').length, ins:e.querySelectorAll('ins,.rev-add').length}));
  await tag(page, 'red umbrella', 'Props');
  await expect(page.locator('.pm-script:visible .tag')).toHaveText('red umbrella');
  const after = await page.locator('.pm-script:visible').evaluate(e => ({del:e.querySelectorAll('del,.rev-del').length, ins:e.querySelectorAll('ins,.rev-add').length}));
  expect(after).toEqual(before);
  await openBreakdown(page);
  await expect(page.getByRole('article',{name:'Breakdown sheet for scene 1'})).toContainText('Red umbrella');
});

test('QA share bad JSON and cross-project document requests are rejected', async ({ page }) => {
  const {projectId, docId} = await fixture(page);
  const {project} = await (await page.request.post('/api/projects',{data:{name:'Other QA project'}})).json();
  expect((await page.request.post(`/api/projects/${project.id}/share-links`,{data:{kind:'breakdown',docId}})).status()).toBe(404);
  expect((await page.request.post(`/api/projects/${projectId}/share-links`,{data:'{broken',headers:{'content-type':'application/json'}})).status()).toBe(400);
  for (const expiresDays of [0,-1,'invalid',3651]) {
    expect((await page.request.post(`/api/projects/${projectId}/share-links`,{data:{kind:'breakdown',docId,expiresDays}})).status()).toBe(400);
  }
});

test('QA deleted scene recovery preserves notes when destination is full', async ({ page }) => {
  await fixture(page); await openBreakdown(page);
  const sheet = page.getByRole('article',{name:/Breakdown sheet for scene/});
  await sheet.getByLabel('Notes for this scene').fill('SOURCE-NOTE');
  await sheet.getByLabel('Notes for this scene').blur();
  await sceneRow(page,'EXT. STREET').click();
  await sheet.getByLabel('Notes for this scene').fill('T'.repeat(5000));
  await sheet.getByLabel('Notes for this scene').blur();
  await page.waitForTimeout(1500);
  await page.getByRole('tab',{name:'Feature',exact:true}).first().click();
  await page.locator('.pm-script:visible').evaluate(root => {
    const v = (root as any).inkView;
    let end = 0;
    v.state.doc.forEach((n:any,pos:number) => { if(n.textContent.includes('EXT. STREET')) end=pos; });
    if(!end) throw new Error('missing second scene');
    v.dispatch(v.state.tr.delete(0,end));
  });
  await openBreakdown(page);
  await page.getByRole('navigation',{name:'Scenes'}).getByRole('button').filter({hasText:'INT. KITCHEN'}).click();
  const orphan = page.getByRole('article',{name:'Breakdown of a deleted scene'});
  await expect(orphan).toContainText('SOURCE-NOTE');
  await orphan.getByLabel('Move to scene').selectOption({label:'1. EXT. STREET - DAY'});
  await orphan.getByRole('button',{name:'Move',exact:true}).click();
  await sceneRow(page,'EXT. STREET').click();
  // The source note must remain recoverable on the page after a successful move.
  expect(await page.locator('.breakdown').innerText() + await sheet.getByLabel('Notes for this scene').inputValue()).toContain('SOURCE-NOTE');
});
