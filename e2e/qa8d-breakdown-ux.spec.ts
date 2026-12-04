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
  await expect(page.locator('.pm-script:visible')).toContainText(text.trim().split('\n')[0].slice(0, 20));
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


async function audit(page:Page, info:any, view:string) {
  const results=[];
  for(const width of [1400,390]) for(const theme of ['dark','light']) {
    await page.setViewportSize({width,height:900});
    if(page.url().includes('/share/')) {
      await page.emulateMedia({colorScheme:theme as 'dark'|'light'}); await page.reload(); await expect(page.getByRole('article')).toHaveCount(3);
    } else if(await page.locator('html').getAttribute('data-theme')!==theme) {
      if(view==='share-dialog'||view==='export') await page.keyboard.press('Escape');
      await cmd(page,'Toggle light/dark theme');
      if(view==='share-dialog') await page.locator('.breakdown').getByRole('button',{name:'Share',exact:true}).click();
      if(view==='export') await cmd(page,'Export / print');
      if(view==='tagger') {await select(page,'keys'); await page.keyboard.press('Control+Shift+g');}
    }
    if(view==='links') { await cmd(page,'Show links and backlinks'); await expect(page.locator('.links-panel')).toBeVisible(); }
    if(view==='tagger') await expect(page.getByRole('dialog',{name:'Breakdown tagger'})).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-theme',theme);
    if(view==='export') await expect(page.getByRole('dialog')).toBeVisible();
    await page.waitForTimeout(300); // allow the modal/theme transition to finish before capture
    await page.screenshot({path:info.outputPath(`${view}-${width}-${theme}.png`),fullPage:true});
    const axe=await new AxeBuilder({page}).analyze();
    expect.soft(axe.violations, `${view} ${width} ${theme}: zero axe violations`).toEqual([]);
    results.push({width,theme,violations:axe.violations.map(v=>({id:v.id,impact:v.impact,nodes:v.nodes.map(n=>({target:n.target,summary:n.failureSummary}))}))});
  }
  writeFileSync(info.outputPath(`${view}-axe.json`),JSON.stringify(results,null,2));
  await page.setViewportSize({width:1400,height:900});
}

test('QA8d complete view theme mobile accessibility matrix',async({page,browser},info)=>{
  test.setTimeout(300000);
  await fixture(page); await breakdownMode(page);
  await tag(page,'red umbrella','Props'); await tag(page,'leather jacket','Wardrobe');
  await tag(page,'police car','Vehicles'); await tag(page,'The old man','Cast','Grandpa');
  await select(page,'keys'); await page.keyboard.press('Control+Shift+g');
  await expect(page.getByLabel('Element name')).toBeFocused();
  await audit(page,info,'tagger'); await page.keyboard.press('Escape');
  await cmd(page,'Show links and backlinks');
  await page.locator('.pm-script:visible .el-action').first().click();
  await expect(page.locator('.links-panel')).toBeVisible(); await audit(page,info,'links');
  await openBreakdown(page); await expect(page.locator('.breakdown')).toBeVisible();
  await audit(page,info,'sheets');
  await page.getByRole('button',{name:/^Elements \(/}).click();
  await audit(page,info,'elements');
  await page.getByRole('button',{name:'Breakdown sheets',exact:true}).click();
  await page.getByRole('article').getByRole('button',{name:/^Red umbrella/}).click();
  await expect(page.locator('.entity-page:visible')).toBeVisible(); await audit(page,info,'entity');
  await cmd(page,'Open graph view'); await expect(page.getByLabel('Interactive relationship graph')).toBeVisible();
  await audit(page,info,'graph');
  await openBreakdown(page);
  await page.locator('.breakdown').getByRole('button',{name:'Share',exact:true}).click();
  await page.getByLabel('Link label').fill('Crew');
  await page.getByRole('button',{name:'Create view-only link'}).click();
  const url=await page.getByLabel('Link Crew').inputValue();
  await audit(page,info,'share-dialog');
  const guestContext=await browser.newContext(); const guest=await guestContext.newPage(); await guest.goto(url); await expect(guest.getByRole('article')).toHaveCount(3);
  await audit(guest,info,'shared'); await guestContext.close();
  await page.keyboard.press('Escape'); await cmd(page,'Export / print');
  await audit(page,info,'export');
});

test('QA8d keyboard only four category tagging',async({page})=>{
  await fixture(page,'INT. STUDIO - DAY\n\nMaya umbrella jacket sedan\n');
  await breakdownMode(page);
  const editor=page.locator('.pm-script:visible');
  await editor.focus(); await page.keyboard.press('Control+End'); await page.keyboard.press('Home');
  for(const [word,category] of [['Maya','Cast'],['umbrella','Props'],['jacket','Wardrobe'],['sedan','Vehicles']]) {
    await page.keyboard.press('Control+Shift+ArrowRight');
    await page.keyboard.press('Control+Shift+g');
    await expect(page.getByLabel('Element name')).toBeFocused();
    for(let i=0;i<20;i++) {
      if(await page.getByRole('button',{name:`Tag as ${category}`,exact:true}).evaluate(e=>e===document.activeElement)) break;
      await page.keyboard.press('Tab');
      await expect(page.getByRole('dialog',{name:'Breakdown tagger'})).toBeVisible();
    }
    await expect(page.getByRole('button',{name:`Tag as ${category}`,exact:true})).toBeFocused();
    await page.keyboard.press('Enter');
  }
  await expect(editor.locator('.tag')).toHaveCount(4);
});

test('QA8d long feature import all sheets graph and tagging latency',async({page},info)=>{
 test.setTimeout(120000);
 const text=Array.from({length:120},(_,i)=>`INT. STUDIO ${i} - DAY\n\nMaya carries umbrella${i} jacket${i} sedan${i}. ${'The crew crosses the room. '.repeat(35)}\n\nMAYA\nReady for the next take.\n`).join('\n');
 const start=Date.now(); const {docId:initialDoc,projectId}=await fixture(page,text);
 const script=(await (await page.request.get(`/api/docs/${initialDoc}/script`)).json()).script;
 script.meta.tags=[];
 for(let i=0;i<360;i++) script.meta.tags.push({id:`qa6d-${i}`,name:`Item ${i}`,category:['props','wardrobe','vehicles'][i%3],color:'#a371f7'});
 let ix=0;
 for(const block of script.blocks) if(block.type==='action') {block.runs=[{text:`Item ${ix}`,tags:[`qa6d-${ix++}`]},{text:` Item ${ix}`,tags:[`qa6d-${ix++}`]},{text:` Item ${ix} `,tags:[`qa6d-${ix++}`]},...block.runs];}
 const imp=await (await page.request.post(`/api/projects/${projectId}/import`,{multipart:{file:{name:'Long.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(script))}}})).json();
 const docId=imp.document.id; await page.goto(`/p/${projectId}/d/${docId}`);
 await expect(page.locator('.pm-script:visible .tag')).toHaveCount(360); const imported=Date.now()-start;
 await breakdownMode(page);
 const times=[];
 for(let i=0;i<12;i++) {const t=Date.now();await tag(page,`umbrella${i}`,'Props');times.push(Date.now()-t);}
 const t=Date.now(); await openBreakdown(page); await expect(page.getByRole('navigation',{name:'Scenes'}).getByRole('button')).toHaveCount(120); const sheets=Date.now()-t;
 const g=Date.now(); await cmd(page,'Open graph view'); await expect(page.getByLabel('Interactive relationship graph')).toBeVisible(); const graph=Date.now()-g;
 writeFileSync(info.outputPath('timings.json'),JSON.stringify({imported,times,sheets,graph}));
 expect((await csv(page,docId)).split('\n').length).toBeGreaterThanOrEqual(121);
 await page.screenshot({path:info.outputPath('long-graph.png')});
});

test('QA8d mobile touch add export print share failure and empty guidance',async({browser},info)=>{
 const context=await browser.newContext({viewport:{width:390,height:844},hasTouch:true}); const page=await context.newPage();
 const {docId}=await fixture(page,'INT. EMPTY ROOM - DAY\n\nA blank wall.\n'); await openBreakdown(page);
 await expect(page.getByText('Nothing in this scene yet. Tag words in the script, or add an element below.')).toBeVisible();
 await page.getByLabel('Element to add to this scene').fill('Touch kettle');
 await page.getByRole('button',{name:'Add',exact:true}).tap(); await expect(page.getByRole('region',{name:'Props'})).toContainText('Touch kettle');
 const download=page.waitForEvent('download'); await page.getByRole('button',{name:'Breakdown CSV',exact:true}).tap();
 const file=await download; expect(file.suggestedFilename()).toContain('breakdown.csv'); await file.saveAs(info.outputPath('breakdown.csv'));
 const popupPromise=page.waitForEvent('popup'); await page.getByRole('button',{name:'Print sheets',exact:true}).tap(); const popup=await popupPromise;
 await expect(popup.locator('body')).toContainText('Touch kettle'); await popup.screenshot({path:info.outputPath('print.png')}); await popup.close();
 await page.route('**/api/projects/*/share-links',route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Service unavailable. Try again.'})}));
 await page.locator('.breakdown').getByRole('button',{name:'Share',exact:true}).tap();
 await expect(page.getByRole('alert')).toContainText('Service unavailable. Try again.');
 await page.screenshot({path:info.outputPath('share-error-mobile.png')});
 await context.close();
});

test('QA8d scene-less empty state and failed import feedback',async({page},info)=>{
 await fixture(page,'A loose line without any scene.\n'); await openBreakdown(page);
 await expect(page.getByText('This script has no scenes yet. Add a scene heading (INT. or EXT.) to start a breakdown.')).toBeVisible();
 await page.locator('input[type=file]').setInputFiles({name:'Broken.json',mimeType:'application/json',buffer:Buffer.from('{broken')});
 await expect(page.locator('.toast.error')).toBeVisible();
 writeFileSync(info.outputPath('import-error.txt'),await page.locator('.toast.error').innerText());
 await page.screenshot({path:info.outputPath('empty-import-error.png')});
 expect(await page.locator('.toast.error').innerText()).toMatch(/fix|correct|choose another|valid JSON|try again/i);
});

test('QA8d moving and discarding deleted sheets undo restores notes and elements',async({page})=>{
 await fixture(page);await openBreakdown(page);
 const sheet=page.getByRole('article',{name:/Breakdown sheet for scene/});
 await sheet.getByLabel('Notes for this scene').fill('SOURCE continuity');await sheet.getByLabel('Notes for this scene').blur();
 await sheet.getByLabel('Element to add to this scene').fill('Source kettle');await sheet.getByRole('button',{name:'Add',exact:true}).click();
 await sceneRow(page,'EXT. STREET').click();await sheet.getByLabel('Notes for this scene').fill('DEST continuity');await sheet.getByLabel('Notes for this scene').blur();await page.waitForTimeout(1500); // allow the initial review snapshot to retain the deleted scene heading
 await page.getByRole('tab',{name:'Feature',exact:true}).click();
 await page.locator('.pm-script:visible').evaluate(root=>{const v=(root as any).inkView;let end=0;v.state.doc.forEach((n:any,pos:number)=>{if(n.textContent.includes('EXT. STREET'))end=pos;});if(!end)throw Error('second scene missing');v.dispatch(v.state.tr.delete(0,end));});
 await openBreakdown(page);await sceneRow(page,'INT. KITCHEN').click();
 const orphan=page.getByRole('article',{name:'Breakdown of a deleted scene'});
 await orphan.getByLabel('Move to scene').selectOption({label:'1. EXT. STREET - DAY'});await orphan.getByRole('button',{name:'Move',exact:true}).click();
 await sceneRow(page,'EXT. STREET').click();await expect(sheet.getByLabel('Notes for this scene')).toHaveValue(/SOURCE continuity/);await expect(sheet).toContainText('Source kettle');
 await page.keyboard.press('Control+z');await expect(sheet.getByLabel('Notes for this scene')).toHaveValue('DEST continuity');
 await sceneRow(page,'INT. KITCHEN').click();await expect(orphan).toContainText('SOURCE continuity');await expect(orphan).toContainText('Source kettle');
 await orphan.getByRole('button',{name:'Discard',exact:true}).click();await page.keyboard.press('Control+z');await sceneRow(page,'INT. KITCHEN').click();await expect(orphan).toContainText('SOURCE continuity');await expect(orphan).toContainText('Source kettle');
});
test('QA8d empty import error names file and tells user next step',async({page})=>{
 await fixture(page);await page.locator('input[type=file]').setInputFiles({name:'Empty-crew.json',mimeType:'application/json',buffer:Buffer.from('')});
 const toast=page.locator('.toast.error');await expect(toast).toContainText('Empty-crew.json');await expect(toast).toContainText(/empty/i);await expect(toast).toContainText(/choose|save|try|check/i);
});

test('QA8d graph keyboard filtering and entity focus keep relevant nodes',async({page})=>{
 await fixture(page);await openBreakdown(page);await page.getByLabel('Element to add to this scene').fill('Hero kettle');await page.getByRole('button',{name:'Add',exact:true}).click();
 await page.getByRole('article').getByRole('button',{name:/^Hero kettle/}).click();await page.getByRole('button',{name:'Show in graph',exact:true}).click();
 await expect(page.getByRole('button',{name:'element Hero kettle',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Graph settings',exact:true}).click();const filter=page.getByRole('searchbox',{name:'Search graph'});await filter.fill('category:props');await expect(page.getByRole('button',{name:'element Hero kettle',exact:true})).toBeVisible();
 await filter.fill('absent-name-qa8d');await expect(page.getByRole('button',{name:'element Hero kettle',exact:true})).toHaveCount(0);await filter.fill('');await expect(page.getByRole('button',{name:'element Hero kettle',exact:true})).toBeVisible();
});

test('QA8d remote notes insert keeps caret and local words across editors',async({page,browser})=>{
 const {projectId,docId}=await fixture(page);const email=`qa8d-${Date.now()}@example.com`;const u=await newUserContext(browser,'Crew editor',email);
 expect((await page.request.post(`/api/projects/${projectId}/members`,{data:{email,role:'editor'}})).ok()).toBeTruthy();await u.page.goto(`/p/${projectId}/d/${docId}`);await expect(u.page.locator('.pm-script:visible')).toBeVisible();await openBreakdown(page);await openBreakdown(u.page);
 const a=page.getByLabel('Notes for this scene'),b=u.page.getByLabel('Notes for this scene');await a.pressSequentially('alpha omega');await expect(b).toHaveValue('alpha omega');await a.focus();await a.evaluate((el:HTMLTextAreaElement)=>el.setSelectionRange(6,6));await b.focus();await b.press('Control+Home');await b.pressSequentially('Crew ');await expect(a).toHaveValue('Crew alpha omega');expect(await a.evaluate((el:HTMLTextAreaElement)=>[el.selectionStart,el.selectionEnd])).toEqual([11,11]);await a.pressSequentially('Alice ');await expect(b).toHaveValue('Crew alpha Alice omega');await u.ctx.close();
});

test('QA8d split pane sheets share notes while tabs remain independent',async({page},info)=>{
 await fixture(page);await openBreakdown(page);await page.getByLabel('Notes for this scene').pressSequentially('Continuity');await page.getByRole('button',{name:'Split right',exact:true}).click();await expect(page.getByLabel('Notes for this scene')).toHaveCount(2);expect.soft((await page.locator('.breakdown-sheet').first().boundingBox())!.width,'split sheet must retain readable width').toBeGreaterThanOrEqual(240);
 const notes=page.getByLabel('Notes for this scene');await expect(notes.nth(0)).toHaveValue('Continuity');await expect(notes.nth(1)).toHaveValue('Continuity');await notes.nth(0).press('Control+End');await notes.nth(0).pressSequentially(' checked');await page.screenshot({path:info.outputPath('split-stale-notes.png')});await expect(notes.nth(1)).toHaveValue('Continuity checked');
});

test('QA8d split current tab command preserves breakdown view kind',async({page})=>{
 await fixture(page);await openBreakdown(page);await cmd(page,'Split current tab to the right');await expect(page.locator('.breakdown:visible')).toHaveCount(2);
});
