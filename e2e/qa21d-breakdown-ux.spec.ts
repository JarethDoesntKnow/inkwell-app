import {test,expect,type Page} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {asAdmin} from './helpers';
test.use({serviceWorkers:'block'});
async function cmd(page:Page,name:string){await page.keyboard.press('Control+p');await page.getByRole('dialog').getByRole('combobox').or(page.getByRole('dialog').getByRole('textbox')).first().fill(name);await page.keyboard.press('Enter');}
async function fixture(page:Page,text:string){await asAdmin(page);const {project}=await(await page.request.post('/api/projects',{data:{name:'QA21d production'}})).json();const response=await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'Feature.fountain',mimeType:'text/plain',buffer:Buffer.from(text)}}});expect(response.ok()).toBeTruthy();const {document}=await response.json();await page.goto(`/p/${project.id}/d/${document.id}`);await expect(page.locator('.pm-script:visible')).toContainText('Continuity');return {p:project.id,d:document.id};}
for(const width of [1400,390])for(const theme of ['dark','light'])test(`QA21d command toast Retry pointer keyboard axe ${width} ${theme}`,async({page},info)=>{
 await fixture(page,'INT. STUDIO - DAY\n\nContinuity lamp.');await page.setViewportSize({width,height:900});if(await page.locator('html').getAttribute('data-theme')!==theme)await cmd(page,'Toggle light/dark theme');await expect(page.locator('html')).toHaveAttribute('data-theme',theme);
 let failed=0;await page.route('**/commands-*.js*',r=>{failed++;return r.abort('failed');});await cmd(page,'Open production breakdown');const retry=page.getByRole('button',{name:'Retry',exact:true});await expect(retry).toBeVisible();expect(failed).toBeGreaterThan(0);
 await page.screenshot({path:info.outputPath(`command-${width}-${theme}.png`)});expect.soft((await new AxeBuilder({page}).analyze()).violations).toEqual([]);expect.soft(await retry.evaluate(e=>{const b=e.getBoundingClientRect();return e.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2));})).toBe(true);
 await retry.focus();await expect(retry).toBeFocused();await page.unroute('**/commands-*.js*');await page.keyboard.press('Enter');await expect(page.getByLabel('Notes for this scene')).toBeVisible();await expect(page.locator('.pm-script')).toContainText('Continuity');
});
test('QA21d feature length every sheet populated print crew and split theme matrix',async({page,browser},info)=>{
 test.setTimeout(240000);const count=100;const text=Array.from({length:count},(_,i)=>`INT. STUDIO ${i} - DAY\n\nContinuity ${i}. ${'The crew checks marks and prepares another take. '.repeat(65)}\n`).join('\n');const {p,d}=await fixture(page,text);await expect(page.locator('.pm-script:visible .el-scene')).toHaveCount(count);await page.keyboard.press('Control+Alt+k');const start=Date.now();for(let i=0;i<count;i++){await page.getByRole('navigation',{name:'Scenes'}).getByRole('button').filter({hasText:`INT. STUDIO ${i} - DAY`}).click();await page.getByLabel('Element to add to this scene').fill(`Continuity kit ${i}`);await page.getByRole('button',{name:'Add',exact:true}).click();await page.getByLabel('Notes for this scene').fill(`Check kit ${i} before rolling`);}
 await info.attach('sheet-timing',{body:JSON.stringify({count,ms:Date.now()-start}),contentType:'application/json'});await page.getByLabel('Notes for this scene').blur();await expect.poll(async()=>await(await page.request.get(`/api/docs/${d}/breakdown/sheets.html`)).text()).toContain('Check kit 99');const print=await(await page.request.get(`/api/docs/${d}/breakdown/sheets.html`)).text();for(let i=0;i<count;i++)expect(print).toContain(`Continuity kit ${i}`);
 const {link}=await(await page.request.post(`/api/projects/${p}/share-links`,{data:{kind:'breakdown',docId:d}})).json();const ctx=await browser.newContext();try{const guest=await ctx.newPage();await guest.goto(`/share/${link.token}`);await expect(guest.getByRole('article')).toHaveCount(count);await expect(guest.locator('body')).toContainText('Check kit 99');}finally{await ctx.close();}
 await cmd(page,'Split current tab to the right');for(const width of [1400,390])for(const theme of ['dark','light']){await page.setViewportSize({width,height:900});if(await page.locator('html').getAttribute('data-theme')!==theme)await cmd(page,'Toggle light/dark theme');await expect(page.locator('html')).toHaveAttribute('data-theme',theme);await page.screenshot({path:info.outputPath(`long-split-${width}-${theme}.png`)});expect.soft((await new AxeBuilder({page}).analyze()).violations).toEqual([]);}
});
test('QA21d keyboard reopens dismissed tagger and retains focus repeatedly',async({page})=>{
 await fixture(page,'INT. STUDIO - DAY\n\nContinuity lamp.');await page.waitForTimeout(400);if(!await page.getByRole('button',{name:/Breakdown mode/}).isVisible())await cmd(page,'Toggle breakdown mode');const editor=page.locator('.pm-script:visible');await editor.focus();await page.keyboard.press('Control+End');await page.keyboard.press('Control+Shift+ArrowLeft');const bubble=page.getByRole('dialog',{name:'Breakdown tagger'});for(let i=0;i<10;i++){await page.keyboard.press('Control+Shift+g');await expect(bubble.getByLabel('Element name'),`Reopen ${i}`).toBeFocused();await page.keyboard.press('Escape');await expect(bubble).toHaveCount(0);}
});
// Reviewed from the unfinished round-20 spec. "Clear details" deletes the element identity (removeElement), so by B68
// the old tag keeps showing its stored name, unattached; a new element given the same name is a different element and
// must not inherit the old tag's scenes, nor lend its fields to the old tag's page.
test('QA21d clearing a tagged element then reusing its name leaves old tags detached',async({page},info)=>{
 await fixture(page,'INT. STUDIO - DAY\n\nContinuity lamp');await page.waitForTimeout(400);if(!await page.getByRole('button',{name:/Breakdown mode/}).isVisible())await cmd(page,'Toggle breakdown mode');await page.locator('.pm-script:visible').focus();await page.keyboard.press('Control+End');await page.keyboard.press('Control+Shift+ArrowLeft');await page.keyboard.press('Control+Shift+g');const bubble=page.getByRole('dialog',{name:'Breakdown tagger'});await bubble.getByLabel('Element name').fill('Hero lamp');await bubble.getByRole('button',{name:'Tag as Props',exact:true}).click();await page.keyboard.press('Control+Alt+k');await expect(page.getByRole('article').getByRole('button',{name:'Hero lamp',exact:true})).toBeVisible();
 await cmd(page,'Open characters & locations database');await page.getByRole('button',{name:'Props & elements',exact:true}).click();await page.getByRole('button',{name:'Clear details for Hero lamp',exact:true}).click();await page.getByLabel('New element name').fill('Hero lamp');await page.getByRole('button',{name:'Add',exact:true}).click();
 // the new element is not tagged anywhere: the Database must not credit it with the old tag's scene
 const db=page.locator('.panel:visible table.grid');await expect.soft(db.locator('tr',{hasText:'Not tagged in any script yet'}).filter({hasText:'Hero lamp'})).toHaveCount(1);
 await db.getByRole('button',{name:'Hero lamp',exact:true}).first().click();const fresh=page.locator('.entity-page:visible');await expect(fresh).toContainText('Nothing links here yet');await fresh.locator('select').first().selectOption('Ready');
 // the sheet keeps the old tag under its own stored name, unattached
 await page.keyboard.press('Control+Alt+k');const pill=page.getByRole('article').getByRole('button',{name:'Hero lamp',exact:true});await expect(pill).toHaveCount(1);await pill.click();
 const stale=page.locator('.entity-page:visible');await expect(stale).toContainText('Scenes in Feature');
 await expect.soft(stale.locator('select').first(),'old tag page must not show the new element\'s fields').not.toHaveValue('Ready');
 await expect.soft(page.locator('.tab.active:visible'),'tab title shows the stored name').toHaveText(/Hero lamp/);
 await page.screenshot({path:info.outputPath('deleted-tag-name-reused.png')});
});
test('QA21d keyboard-only tag, flagged change review, undo and theme matrix',async({page},info)=>{
 await fixture(page,'INT. STUDIO - DAY\n\nContinuity lamp.\n\nEXT. YARD - NIGHT\n\nRain machine runs.');await page.waitForTimeout(400);if(!await page.getByRole('button',{name:/Breakdown mode/}).isVisible())await cmd(page,'Toggle breakdown mode');
 const editor=page.locator('.pm-script:visible');await editor.focus();await page.keyboard.press('Control+End');await page.keyboard.press('Control+Shift+ArrowLeft');await page.keyboard.press('Control+Shift+ArrowLeft');await page.keyboard.press('Control+Shift+g');
 const bubble=page.getByRole('dialog',{name:'Breakdown tagger'});const nameField=bubble.getByLabel('Element name');await expect(nameField).toBeFocused();
 // the prefilled suggestion should be selected so typing replaces it (caret at the end makes "RunsRain tower")
 expect.soft(await nameField.evaluate((e:HTMLInputElement)=>[e.value.length>0,e.selectionStart===0&&e.selectionEnd===e.value.length]),'suggested name is selected on open').toEqual([true,true]);
 await page.keyboard.press('Control+a');await page.keyboard.type('Rain tower');
 let found=false;for(let i=0;i<40&&!found;i++){await page.keyboard.press('Tab');await expect(bubble,`Tab ${i} keeps the tagger open`).toBeVisible();found=await page.evaluate(()=>document.activeElement?.getAttribute('aria-label')==='Tag as Special Effects'||document.activeElement?.textContent?.trim()==='Special Effects');}
 expect(found,'Tab reaches the Special Effects category').toBe(true);await page.keyboard.press('Enter');await expect(bubble).toHaveCount(0);
 await page.keyboard.press('Control+Alt+k');const scenes=page.getByRole('navigation',{name:'Scenes'});await scenes.getByRole('button').filter({hasText:'EXT. YARD - NIGHT'}).focus();await page.keyboard.press('Enter');
 const sheet=page.getByRole('article');await expect(sheet.getByRole('button',{name:'Rain tower',exact:true})).toBeVisible();await page.getByLabel('Notes for this scene').focus();await page.keyboard.type('Need water truck');
 // first visit: never reviewed, so not flagged; edit the scene, mark reviewed by keyboard, then undo
 await page.waitForTimeout(2000);await page.getByRole('tab',{name:/^Feature/}).first().click();await editor.focus();await page.keyboard.press('Control+End');await page.keyboard.type(' It pours.');await page.waitForTimeout(500);
 await page.keyboard.press('Control+Alt+k');await scenes.getByRole('button').filter({hasText:'EXT. YARD - NIGHT'}).click();const alert=sheet.getByRole('alert');
 await expect(alert).toHaveCount(1);{await expect(alert).toContainText('The script changed');for(const width of [1400,390])for(const theme of ['dark','light']){await page.setViewportSize({width,height:900});if(await page.locator('html').getAttribute('data-theme')!==theme)await cmd(page,'Toggle light/dark theme');await page.screenshot({path:info.outputPath(`flagged-${width}-${theme}.png`)});expect.soft((await new AxeBuilder({page}).analyze()).violations.map(v=>v.id),`${width} ${theme}`).toEqual([]);}
  await page.setViewportSize({width:1400,height:900});const mark=alert.getByRole('button',{name:'Mark reviewed'});await mark.focus();await page.keyboard.press('Enter');await expect(alert).toHaveCount(0);info.annotations.push({type:'focus-after-mark',description:await page.evaluate(()=>document.activeElement?.outerHTML.slice(0,120)??'none')});await page.keyboard.press('Control+z');await expect(alert).toHaveCount(1);}
});
// Tagging new words with the name of a deleted element must make (or join) a live element, not attach them to the
// deleted identity through the stale tag definition that still carries that name.
test('QA21d tagging a deleted element name again attaches the new words to a live element',async({page})=>{
 const {d}=await fixture(page,'INT. STUDIO - DAY\n\nSpare bulb\n\nContinuity lamp');await page.waitForTimeout(400);if(!await page.getByRole('button',{name:/Breakdown mode/}).isVisible())await cmd(page,'Toggle breakdown mode');
 const bubble=page.getByRole('dialog',{name:'Breakdown tagger'});const tag=async()=>{await page.keyboard.press('Control+Shift+g');await bubble.getByLabel('Element name').fill('Hero lamp');await bubble.getByRole('button',{name:'Tag as Props',exact:true}).click();await expect(bubble).toHaveCount(0);};
 await page.locator('.pm-script:visible').focus();await page.keyboard.press('Control+End');await page.keyboard.press('Control+Shift+ArrowLeft');await tag();
 const tags=async()=>{const doc=JSON.parse(await(await page.request.get(`/api/docs/${d}/export/json`)).text()).document;return {defs:doc.meta.tags as {id:string;elementId?:string}[],runs:(doc.blocks as {runs?:{text:string;tags?:string[]}[]}[]).flatMap(b=>b.runs||[])};};
 await expect.poll(async()=>(await tags()).defs.length).toBe(1);const deleted=(await tags()).defs[0].elementId;
 await cmd(page,'Open characters & locations database');await page.getByRole('button',{name:'Props & elements',exact:true}).click();await page.getByRole('button',{name:'Clear details for Hero lamp',exact:true}).click();
 await page.getByRole('tab',{name:/^Feature/}).first().click();await page.locator('.pm-script:visible').getByText('Spare bulb').dblclick({position:{x:50,y:5}});await tag();
 await expect.poll(async()=>(await tags()).runs.find(r=>r.text==='bulb')?.tags?.length??0).toBe(1);
 const t=await tags();const bulbTag=t.defs.find(x=>x.id===t.runs.find(r=>r.text==='bulb')!.tags![0])!;
 expect.soft(bulbTag.elementId,'the new tag must not carry the deleted identity').not.toBe(deleted);
 // a status set on the element now shows on the elements CSV for the newly tagged words
 await cmd(page,'Open characters & locations database');await page.getByRole('button',{name:'Props & elements',exact:true}).click();await page.getByLabel('Status of Hero lamp').first().selectOption('Ready');
 await expect.poll(async()=>await(await page.request.get(`/api/docs/${d}/breakdown/elements.csv`)).text(),{timeout:5000}).toContain('Ready');
});
