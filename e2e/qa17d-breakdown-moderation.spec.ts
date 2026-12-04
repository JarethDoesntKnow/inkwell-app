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







test('QA17d owner can delete a collaborator comment through visible controls', async ({page,browser},info)=>{
 const {projectId,docId}=await fixture(page);
 const email=`qa17d-${Date.now()}@example.com`;
 const member=await newUserContext(browser,'Continuity supervisor',email);
 try {
  expect((await page.request.post(`/api/projects/${projectId}/members`,{data:{email,role:'editor'}})).ok()).toBeTruthy();
  await member.page.goto(`/p/${projectId}/d/${docId}`);
  await expect(member.page.locator('.pm-script:visible')).toBeVisible();
  await member.page.locator('.pm-script:visible .el-action').first().click();
  await member.page.keyboard.press('Control+Alt+m');
  const input=member.page.getByPlaceholder('Write a comment… (@ to mention)');
  await input.fill('Check umbrella continuity');await input.press('Enter');
  await cmd(page,'Show comments');
  await expect(page.locator('.thread')).toContainText('Check umbrella continuity');
  await expect(page.locator('.thread')).toContainText('Continuity supervisor');
  await page.screenshot({path:info.outputPath('owner-moderation.png')});
  expect((await new AxeBuilder({page}).analyze()).violations).toEqual([]);
  await expect(page.locator('.thread').getByRole('button',{name:'Delete message'})).toBeVisible();
  await page.locator('.thread').getByRole('button',{name:'Delete message'}).click();
  await expect(member.page.locator('.thread')).toHaveCount(0);
 } finally {await member.ctx.close();}
});

test('QA17d unrelated editor receives honest comment resolve controls', async ({page,browser},info)=>{
 const {projectId,docId}=await fixture(page);
 await page.locator('.pm-script:visible .el-action').first().click();
 await page.keyboard.press('Control+Alt+m');
 const input=page.getByPlaceholder('Write a comment… (@ to mention)');
 await input.fill('Owner approval required');await input.press('Enter');
 const email=`qa17d-resolve-${Date.now()}@example.com`;
 const member=await newUserContext(browser,'Crew editor',email);
 try {
  await page.request.post(`/api/projects/${projectId}/members`,{data:{email,role:'editor'}});
  await member.page.goto(`/p/${projectId}/d/${docId}`);
  await expect(member.page.locator('.pm-script:visible')).toBeVisible();
  await cmd(member.page,'Show comments');
  await expect(member.page.locator('.thread')).toContainText('Owner approval required');
  await member.page.locator('.thread').getByRole('button',{name:'Resolve',exact:true}).click();
  await expect(member.page.locator('.thread')).toHaveCount(1);
  await member.page.waitForTimeout(600);
  await member.page.screenshot({path:info.outputPath('refused-resolve.png')});
  await expect(member.page.locator('.thread').getByRole('button',{name:'Resolve',exact:true})).toBeDisabled();
 } finally {await member.ctx.close();}
});

test('QA17d local restore recovers reviewed snapshot visible flags and notes',async({page},info)=>{
 await page.clock.install();await fixture(page);await openBreakdown(page);
 await page.getByLabel('Notes for this scene').fill('Saved continuity');
 await page.getByLabel('Notes for this scene').blur();
 await page.clock.fastForward(1500);
 await page.clock.fastForward(21000);
 await cmd(page,'Open local backups');
 const row=page.locator('.timeline-item').filter({hasText:'Feature'}).first();
 await expect(row).toBeVisible();await row.click();
 await page.getByRole('tab',{name:'Feature',exact:true}).click();
 await page.locator('.pm-script:visible .el-action').first().click();
 await page.keyboard.press('End');await page.keyboard.type(' Continuity changed.');
 await openBreakdown(page);
 await expect(page.getByRole('article').getByRole('alert')).toContainText('text edited');
 await page.getByRole('button',{name:'Mark reviewed',exact:true}).click();
 await page.getByLabel('Notes for this scene').fill('After backup');await page.getByLabel('Notes for this scene').blur();
 await page.getByRole('tab',{name:/Local backups/}).click();
 await page.getByRole('button',{name:'Restore',exact:true}).click();
 await page.getByRole('dialog').getByRole('button',{name:'Restore',exact:true}).click();
 await page.getByRole('tab',{name:/Breakdown: Feature/}).click();
 await expect(page.getByLabel('Notes for this scene')).toHaveValue('Saved continuity');
 await expect(page.getByRole('article').getByRole('alert')).toHaveCount(0);
 await page.screenshot({path:info.outputPath('restored-reviewed-sheet.png')});
 // If the saved snapshot was replaced by the later snapshot, restoring the old text would be flagged.
});

test('QA17d long production dozen renames stay live in split entity panes',async({page},info)=>{
 test.setTimeout(120000);
 const text=Array.from({length:120},(_,i)=>`INT. UNIT ${i} - DAY\n\nCrew checks room ${i}. ${'Continuity detail. '.repeat(70)}\n`).join('\n');
 const {docId,projectId}=await fixture(page,text);
 const script=(await(await page.request.get(`/api/docs/${docId}/script`)).json()).script;
 script.meta.tags=Array.from({length:360},(_,i)=>({id:`qa17d-${i}`,name:`Item ${i}`,category:'props',color:'#a371f7',element:true}));
 let ix=0;for(const b of script.blocks)if(b.type==='action') b.runs=[...Array.from({length:3},()=>{const t=script.meta.tags[ix++];return{text:t.name+' ',tags:[t.id]};}),...b.runs];
 const imp=await(await page.request.post(`/api/projects/${projectId}/import`,{multipart:{file:{name:'Long.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(script))}}})).json();
 await page.goto(`/p/${projectId}/d/${imp.document.id}`);await expect(page.locator('.pm-script:visible .tag')).toHaveCount(360);
 await openBreakdown(page);await expect(page.getByRole('navigation',{name:'Scenes'}).getByRole('button')).toHaveCount(120);
 await page.getByRole('article').getByRole('button',{name:'Item 0',exact:true}).click();await cmd(page,'Split current tab to the right');
 const timings=[];
 for(let i=0;i<12;i++){
  const t=Date.now();const name=`Hero equipment ${i}`;
  await page.getByLabel('Element name').last().fill(name);await page.getByLabel('Element name').last().blur();
  for(const field of await page.getByLabel('Element name').all())await expect(field).toHaveValue(name);
  timings.push(Date.now()-t);
 }
 writeFileSync(info.outputPath('rename-timings.json'),JSON.stringify(timings));
 expect(Math.max(...timings)).toBeLessThan(3000);
 await page.screenshot({path:info.outputPath('dozen-renames-split.png')});
});

test('QA17d server backup JSON restores reviewed sheet notes and change detection',async({page},info)=>{
 const {projectId,docId}=await fixture(page);await openBreakdown(page);
 await page.getByLabel('Notes for this scene').fill('Server copy continuity');await page.getByLabel('Notes for this scene').blur();
 await page.waitForTimeout(1500);
 await expect.poll(()=>csv(page,docId)).toContain('Server copy continuity');
 const {unzipSync}=await import('fflate');
 const backup=await(await page.request.post('/api/admin/backups')).json();
 const files=unzipSync(await(await page.request.get(`/api/admin/backups/${backup.file}`)).body());
 const file=Object.keys(files).find(k=>k.endsWith(`-${docId}.json`))!;expect(file).toBeTruthy();
 const {project}=await(await page.request.post('/api/projects',{data:{name:'Restored server copy'}})).json();
 const imported=await(await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'Restored.json',mimeType:'application/json',buffer:Buffer.from(files[file])}}})).json();
 await page.goto(`/p/${project.id}/d/${imported.document.id}`);await expect(page.locator('.pm-script:visible')).toBeVisible();await openBreakdown(page);
 await expect(page.getByLabel('Notes for this scene')).toHaveValue('Server copy continuity');
 await expect(page.getByRole('article').getByRole('alert')).toHaveCount(0);
 await page.getByRole('tab',{name:'Restored',exact:true}).click();
 await page.locator('.pm-script:visible .el-action').first().click();await page.keyboard.press('End');await page.keyboard.type(' Changed after server restore.');
 await openBreakdown(page);await expect(page.getByRole('article').getByRole('alert')).toContainText('text edited');
 await page.screenshot({path:info.outputPath('server-restored-review.png')});
});

test('QA17d populated sidebars alongside narrow sheets both themes mobile zero axe',async({page},info)=>{
 test.setTimeout(180000);await fixture(page);
 await page.locator('.pm-script:visible .el-action').first().click();
 await page.keyboard.press('Control+Alt+b');await page.keyboard.press('Control+Alt+m');
 const comment=page.getByPlaceholder('Write a comment… (@ to mention)');await comment.fill('Watch the umbrella between takes');await comment.press('Enter');
 await cmd(page,'Show project chat');
 const chat=page.getByPlaceholder('Message the team… (@ to mention)');await chat.fill('Crew call at six');await chat.press('Enter');
 await page.locator('.pm-script:visible').focus();
 await openBreakdown(page);await page.getByLabel('Notes for this scene').fill('Check matching coverage');await page.getByLabel('Notes for this scene').blur();
 await cmd(page,'Split current tab to the right');
 for(const width of [1400,390])for(const theme of ['dark','light']){
  await page.setViewportSize({width,height:900});
  if(await page.locator('html').getAttribute('data-theme')!==theme)await cmd(page,'Toggle light/dark theme');
  await expect(page.locator('html')).toHaveAttribute('data-theme',theme);
  await cmd(page,'Show outline');
  const tabs=page.getByRole('tablist',{name:'Right sidebar views'});
  if(!await tabs.isVisible())await cmd(page,'Show outline');
  for(const panel of ['Outline','Comments','Revisions','Statistics','History','Chat','Bookmarks','Checks','Links','Call']){
   await tabs.getByRole('tab',{name:panel,exact:true}).click();
   await expect(page.getByRole('complementary',{name:'Right sidebar'}).locator('.sidebar-body')).not.toContainText('Loading…');
   await page.screenshot({path:info.outputPath(`populated-${panel}-${width}-${theme}.png`)});
   const a=await new AxeBuilder({page}).analyze();writeFileSync(info.outputPath(`${panel}-${width}-${theme}-axe.json`),JSON.stringify(a.violations,null,2));expect.soft(a.violations).toEqual([]);
  }
 }
});
