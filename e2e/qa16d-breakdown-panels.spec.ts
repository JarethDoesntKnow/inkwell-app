import Database from 'better-sqlite3';
import { join } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { writeFileSync } from 'node:fs';
import { asAdmin, newUserContext } from './helpers';

test.use({ serviceWorkers: 'block' });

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






for (const kind of ['script','notes','mindmap']) test(`QA16d ${kind} empty sidebar guidance theme mobile axe`,async({page},info)=>{
 test.setTimeout(300000);
 await fixture(page,'A loose continuity note.\n');
 if(kind==='notes')await cmd(page,'New note');
 if(kind==='mindmap')await cmd(page,'New mind map');
 await cmd(page,'Show outline');
 const tabs=page.getByRole('tablist',{name:'Right sidebar views'});
 if(!await tabs.isVisible())await cmd(page,'Show outline');
 for(const width of [1400,390])for(const theme of ['dark','light']){
  await page.setViewportSize({width,height:900});
  if(await page.locator('html').getAttribute('data-theme')!==theme)await cmd(page,'Toggle light/dark theme');
  await expect(page.locator('html')).toHaveAttribute('data-theme',theme);
  await cmd(page,'Show outline');
  for(const panel of ['Outline','Comments','Revisions','Statistics','History','Chat','Bookmarks','Checks','Links','Call']){
   await tabs.getByRole('tab',{name:panel,exact:true}).click();
   await expect(page.getByRole('complementary',{name:'Right sidebar'}).locator('.sidebar-body')).not.toContainText('Loading…');
   if(panel==='Outline'){
    await expect(page.getByRole('complementary',{name:'Right sidebar'}).locator('[role=tree]')).toHaveCount(0);
    if(kind==='mindmap')await expect(page.getByRole('complementary',{name:'Right sidebar'}).locator('.sidebar-body')).toContainText(/mind map/i);
    if(kind==='notes')await expect(page.getByRole('complementary',{name:'Right sidebar'}).locator('.sidebar-body')).toContainText(/note/i);
   }
   await page.screenshot({path:info.outputPath(`${kind}-${panel}-${width}-${theme}.png`)});
   const a=await new AxeBuilder({page}).analyze();
   writeFileSync(info.outputPath(`${panel}-${width}-${theme}-axe.json`),JSON.stringify(a.violations,null,2));
   expect.soft(a.violations,`${kind} ${panel} ${width} ${theme}`).toEqual([]);
  }
 }
});

test('QA16d sidebar lazy failure stays contained and recovers on panel change',async({page},info)=>{
 await fixture(page);await openBreakdown(page);
 await page.getByLabel('Notes for this scene').fill('Continuity survives sidebar failure');
 await page.route('**/Production-*.js',r=>r.abort('failed'));
 await cmd(page,'Show outline');
 const tabs=page.getByRole('tablist',{name:'Right sidebar views'});
 if(!await tabs.isVisible())await cmd(page,'Show outline');
 await tabs.getByRole('tab',{name:'Statistics',exact:true}).click();
 await expect(page.getByRole('alert')).toContainText('This panel could not open. Try reopening it.');
 await page.getByLabel('Notes for this scene').fill('Still editable');
 await tabs.getByRole('tab',{name:'Outline',exact:true}).click();
 await expect(page.getByRole('alert')).toHaveCount(0);
 await expect(page.getByLabel('Notes for this scene')).toHaveValue('Still editable');
 await page.screenshot({path:info.outputPath('sidebar-failure-contained.png')});
 expect((await new AxeBuilder({page}).analyze()).violations).toEqual([]);
});
