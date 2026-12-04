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





test('QA15d mind map populated and empty theme mobile narrow axe', async ({page}, info) => {
 test.setTimeout(180000);
 const {projectId}=await fixture(page);
 await openBreakdown(page);
 await page.locator('textarea[aria-label="Notes for this scene"]:visible').fill('Other pane survives');
 await cmd(page,'Split current tab to the right');
 await cmd(page,'New mind map');
 const map=page.getByRole('application',{name:'Mind map'});
 await expect(map).toBeVisible();
 await page.evaluate(()=>{for(const c of (window as any).__inkConns.values()){const m=c.ydoc.getMap('mind');if(m.has('nodes'))m.set('nodes',{});}});
 await expect(map.getByRole('button',{name:'Start mind map'})).toHaveCount(1);
 for(const populated of [false,true]) {
  if(populated) {await page.setViewportSize({width:1400,height:900});await page.getByRole('button',{name:'Center',exact:true}).click();await map.getByRole('button',{name:'Start mind map'}).click();await expect(map.getByRole('button',{name:'Central idea',exact:true})).toBeVisible();}
  for(const width of [1400,390])for(const theme of ['dark','light']) {
   await page.setViewportSize({width,height:900});
   await page.getByRole('button',{name:'Center',exact:true}).click();
   if(await page.locator('html').getAttribute('data-theme')!==theme)await cmd(page,'Toggle light/dark theme');
   await expect(page.locator('html')).toHaveAttribute('data-theme',theme);await page.waitForTimeout(300);
   await expect(page.locator('textarea[aria-label="Notes for this scene"]:visible')).toHaveValue('Other pane survives');
   await page.screenshot({path:info.outputPath(`mind-${populated}-${width}-${theme}.png`),fullPage:true});
   const a=await new AxeBuilder({page}).analyze();writeFileSync(info.outputPath(`mind-${populated}-${width}-${theme}-axe.json`),JSON.stringify(a.violations,null,2));expect.soft(a.violations).toEqual([]);
  }
 }
});

test('QA15d failed view leaves sibling sheet usable with recovery guidance',async({page},info)=>{
 await fixture(page);await openBreakdown(page);
 await page.locator('textarea[aria-label="Notes for this scene"]:visible').fill('Keep the working sheet');
 await cmd(page,'Split current tab to the right');
 await page.route('**/MindMap-*.js',r=>r.abort('failed'));
 await cmd(page,'New mind map');
 await expect(page.getByRole('alert')).toContainText('This view could not load. Close it and reopen it to try again.');
 await expect(page.locator('textarea[aria-label="Notes for this scene"]:visible')).toHaveValue('Keep the working sheet');
 await page.locator('textarea[aria-label="Notes for this scene"]:visible').fill('Sibling remains editable');
 await expect(page.locator('textarea[aria-label="Notes for this scene"]:visible')).toHaveValue('Sibling remains editable');
 await page.screenshot({path:info.outputPath('isolated-view-error.png')});
 const audit=await new AxeBuilder({page}).analyze();writeFileSync(info.outputPath('view-error-axe.json'),JSON.stringify(audit.violations,null,2));expect(audit.violations).toEqual([]);
});

test('QA15d owner releases orphan lock with keyboard command preserving text',async({page,browser},info)=>{
 await asAdmin(page);
 const owner=await newUserContext(browser,'Production owner',`qa15d-owner-${Date.now()}@example.com`);
 try {
 const {project}=await(await owner.page.request.post('/api/projects',{data:{name:'Crew departure'}})).json();
 const raw={meta:{template:'feature'},blocks:[{kind:'line',id:'orphan',type:'action',lockedBy:'departed-crew',runs:[{text:'Continuity stays intact'}]}]};
 const {document:d}=await(await owner.page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'Locked.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(raw))}}})).json();
 await owner.page.goto(`/p/${project.id}/d/${d.id}`);
 await owner.page.locator('.pm-script:visible').getByText('Continuity stays intact').click();
 await owner.page.keyboard.press('Control+Alt+l');
 await expect.poll(async()=>((await(await owner.page.request.get(`/api/docs/${d.id}/script`)).json()).script.blocks[0]).lockedBy).toBeFalsy();
 await expect(owner.page.locator('.pm-script:visible')).toContainText('Continuity stays intact');
 await owner.page.screenshot({path:info.outputPath('released-orphan.png')});
 }finally{await owner.ctx.close();}
});

test('QA15d local backups selected preview theme mobile axe',async({page},info)=>{
 test.setTimeout(120000);await page.clock.install();await fixture(page);
 await page.clock.fastForward(21000);await cmd(page,'Open local backups');
 const row=page.locator('.timeline-item').filter({hasText:'Feature'});
 await expect(row).toHaveCount(1);await row.click();
 await expect(page.getByRole('button',{name:'Restore',exact:true})).toBeVisible();
 for(const width of [1400,390])for(const theme of ['dark','light']){
  await page.setViewportSize({width,height:900});
  if(await page.locator('html').getAttribute('data-theme')!==theme)await cmd(page,'Toggle light/dark theme');
  await expect(page.locator('html')).toHaveAttribute('data-theme',theme);
  await page.screenshot({path:info.outputPath(`backups-${width}-${theme}.png`),fullPage:true});
  await expect.soft(page.getByRole('button',{name:'Restore',exact:true}),'Restore must remain on screen at mobile width').toBeInViewport();
  if(width===390){let error='';try{await page.getByRole('button',{name:'Restore',exact:true}).click({timeout:1500});await page.getByRole('dialog').getByRole('button',{name:'Cancel',exact:true}).click();}catch(e){error=String(e);}expect.soft(error,'Restore must be clickable on mobile').toBe('');}
  const a=await new AxeBuilder({page}).analyze();writeFileSync(info.outputPath(`backups-${width}-${theme}-axe.json`),JSON.stringify(a.violations,null,2));expect.soft(a.violations).toEqual([]);
 }
});
