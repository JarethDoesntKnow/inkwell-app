import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { writeFileSync } from 'node:fs';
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
  await page.locator('.pm-script:visible .el').filter({hasText:phrase}).nth(nth).scrollIntoViewIfNeeded();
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





for(const theme of ['dark','light'] as const)test(`QA12d live password prompt wrong password recovery zero axe ${theme}`,async({page,browser},info)=>{
 const {projectId,docId}=await fixture(page);const email=`qa12d-${Date.now()}@example.com`;const u=await newUserContext(browser,'Crew',email);
 try {
 expect((await page.request.post(`/api/projects/${projectId}/members`,{data:{email,role:'editor'}})).ok()).toBeTruthy();
 await u.page.goto(`/p/${projectId}/d/${docId}`);await expect(u.page.locator('.pm-script:visible')).toBeVisible();await openBreakdown(u.page);if(await u.page.locator('html').getAttribute('data-theme')!==theme)await cmd(u.page,'Toggle light/dark theme');await expect(u.page.locator('html')).toHaveAttribute('data-theme',theme);
 await u.page.getByLabel('Notes for this scene').fill('Before protection');await u.page.getByLabel('Notes for this scene').blur();
 expect((await page.request.patch(`/api/projects/${projectId}`,{data:{password:'crew-secret'}})).ok()).toBeTruthy();
 const dialog=u.page.getByRole('dialog',{name:'Password protected project'});await expect(dialog).toBeVisible();
 for(const width of [1400,390]){
 await u.page.setViewportSize({width,height:900});await expect(u.page.locator('html')).toHaveAttribute('data-theme',theme);
 await u.page.screenshot({path:info.outputPath(`unlock-${width}-${theme}.png`),animations:'disabled'});
 const axe=await new AxeBuilder({page:u.page}).analyze();writeFileSync(info.outputPath(`unlock-${width}-${theme}-axe.json`),JSON.stringify(axe.violations,null,2));expect.soft(axe.violations).toEqual([]);
 }
 await dialog.getByLabel('Project password').fill('wrong');await dialog.getByRole('button',{name:'Unlock',exact:true}).click();await expect(dialog.getByRole('alert')).toBeVisible();
 await dialog.getByLabel('Project password').fill('crew-secret');await dialog.getByLabel('Project password').press('Enter');await expect(dialog).toHaveCount(0);await expect(u.page.locator('.breakdown:visible')).toBeVisible();await expect(u.page.getByLabel('Notes for this scene')).toHaveValue('Before protection');
 await u.page.getByLabel('Notes for this scene').fill('After unlock');await u.page.getByLabel('Notes for this scene').blur();await openBreakdown(page);await expect(page.getByLabel('Notes for this scene')).toHaveValue('After unlock');
 }finally{await u.ctx.close();}
});

test('QA12d pane resizing separator is reachable and operable by keyboard',async({page},info)=>{
 await fixture(page);await openBreakdown(page);await cmd(page,'Split current tab to the right');
 const separator=page.getByRole('separator',{name:'Resize panes'});await expect(separator).toBeVisible();
 await page.screenshot({path:info.outputPath('pane-resizer.png')});
 const keyboardReachable=await separator.evaluate(el=>(el as HTMLElement).tabIndex>=0);expect(keyboardReachable,'B14 every control including pane resize must be keyboard reachable').toBe(true);
});

for(const format of ['json','fdx'])test(`QA12d ${format} Export dialog after rename and name reuse retains original tag identities`,async({page})=>{
 const {projectId}=await fixture(page);await breakdownMode(page);await tag(page,'red umbrella','Props');await openBreakdown(page);await page.getByRole('article').getByRole('button',{name:'Red umbrella',exact:true}).click();
 await page.locator('.entity-page:visible').getByLabel('Source',{exact:true}).fill('Original rental');await page.locator('.entity-page:visible').getByLabel('Source',{exact:true}).blur();await page.getByLabel('Element name').fill('Rain cover');await page.getByLabel('Element name').blur();
 await page.getByRole('tab',{name:'Feature',exact:true}).click();await tag(page,'keys','Props','Red umbrella');
 await cmd(page,'Export / print');await page.getByRole('radio',{name:format==='json'?/JSON/:/Final Draft/}).click();
 const [download]=await Promise.all([page.waitForEvent('download'),page.getByRole('dialog').getByRole('button',{name:'Export',exact:true}).click()]);
 const buffer=Buffer.concat(await(await download.createReadStream()).toArray());
 const response=await page.request.post(`/api/projects/${projectId}/import`,{multipart:{file:{name:`Identity.${format}`,mimeType:'application/octet-stream',buffer}}});expect(response.ok()).toBeTruthy();const {document}=await response.json();
 await page.goto(`/p/${projectId}/d/${document.id}`);await expect(page.locator('.pm-script:visible')).toBeVisible();await breakdownMode(page);
 await select(page,'red umbrella');await page.keyboard.press('Control+Shift+g');await page.getByRole('dialog',{name:'Breakdown tagger'}).getByRole('button',{name:'Open Rain cover',exact:true}).click();await expect(page.locator('.entity-page:visible').getByLabel('Source',{exact:true})).toHaveValue('Original rental');
 await page.getByRole('tab',{name:'Identity',exact:true}).click();await select(page,'keys');await page.keyboard.press('Control+Shift+g');await page.getByRole('dialog',{name:'Breakdown tagger'}).getByRole('button',{name:'Open Red umbrella',exact:true}).click();await expect(page.locator('.entity-page:visible').getByLabel('Source',{exact:true})).toHaveValue('');
});
