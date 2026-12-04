import { test, expect, type Page } from '@playwright/test';
import { asAdmin } from './helpers';
import { writeFileSync } from 'node:fs';
async function fixture(page: Page, count = 1) {
 await asAdmin(page);
 const {project}=await(await page.request.post('/api/projects',{data:{name:`QA7d ${Date.now()}`}})).json();
 const tags=Array.from({length:360},(_,i)=>({id:`t${i}`,name:`Item ${i}`,category:['props','wardrobe','vehicles'][i%3],color:'#a371f7',element:true}));
 const blocks=Array.from({length:count},(_,i)=>[{kind:'line',type:'scene',id:`s${i}`,runs:[{text:`INT. ROOM ${i} - DAY`}]},{kind:'line',type:'action',id:`a${i}`,runs:[...tags.slice(i*3,i*3+3).map(t=>({text:t.name+' ',tags:[t.id]})),{text:'Crew prepares the room. '.repeat(50)}]}]).flat();
 const r=await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'Feature.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({meta:{template:'feature',tags},blocks}))}}}); expect(r.ok()).toBeTruthy();
 const {document}=await r.json();await page.goto(`/p/${project.id}/d/${document.id}`);await expect(page.locator('.pm-script:visible .el-scene')).toHaveCount(count);await page.keyboard.press('Control+Alt+k');await expect(page.getByRole('article')).toBeVisible();return {docId:document.id};
}
test('QA7d long script note typing latency and persistence',async({page},info)=>{
 test.setTimeout(120000);const {docId}=await fixture(page,120);const notes=page.getByLabel('Notes for this scene');await notes.focus();
 const samples:number[]=[];const sentence='Continuity: jacket dry, hero sedan clean, umbrella closed.';
 for(const c of sentence){const start=Date.now();await notes.pressSequentially(c);samples.push(Date.now()-start);}
 await expect(notes).toHaveValue(sentence);await notes.blur();await expect.poll(async()=>(await page.request.get(`/api/docs/${docId}/breakdown/scenes.csv`)).text()).toContain(sentence);
 writeFileSync(info.outputPath('note-latency.json'),JSON.stringify({samples,max:Math.max(...samples),median:[...samples].sort((a,b)=>a-b)[Math.floor(samples.length/2)]}));
 await page.reload();await page.keyboard.press('Control+Alt+k');await expect(notes).toHaveValue(sentence);expect(Math.max(...samples)).toBeLessThan(1000);
});
test('QA7d sheet additions and removals undo redo via keyboard',async({page})=>{
 await fixture(page);const name=page.getByLabel('Element to add to this scene');await name.fill('Hero suitcase');await page.getByRole('button',{name:'Add',exact:true}).click();await expect(page.getByRole('article')).toContainText('Hero suitcase');await name.blur();
 await page.keyboard.press('Control+z');await expect(page.getByRole('article')).not.toContainText('Hero suitcase');await page.keyboard.press('Control+Shift+z');await expect(page.getByRole('article')).toContainText('Hero suitcase');
 await page.waitForTimeout(600);await page.getByRole('button',{name:/Remove Hero suitcase/}).click();await expect(page.getByRole('article')).not.toContainText('Hero suitcase');await page.keyboard.press('Control+z');await expect(page.getByRole('article')).toContainText('Hero suitcase');
});
test('QA7d failed import identifies file and next step',async({page})=>{
 await fixture(page);await page.locator('input[type=file]').setInputFiles({name:'Crew-broken.json',mimeType:'application/json',buffer:Buffer.from('{broken')});const error=page.locator('.toast.error');await expect(error).toBeVisible();await expect(error).toContainText('Crew-broken.json');await expect(error).toContainText(/JSON/i);await expect(error).toContainText(/fix|correct|choose|try again|check|save it again/i);
});
test('QA7d restore the selected script backup restores notes',async({page})=>{
 await page.clock.install();await fixture(page);await page.getByLabel('Notes for this scene').fill('Backup continuity');await page.getByLabel('Notes for this scene').blur();await page.clock.fastForward(21000);
 await page.keyboard.press('Control+p');await page.getByPlaceholder('Type a command…').fill('Open local backups');await page.keyboard.press('Enter');await expect(page.locator('.timeline-item').filter({hasText:'Feature'}).first()).toBeVisible();
 await page.getByRole('tab',{name:/Breakdown: Feature/}).click();await page.getByLabel('Notes for this scene').fill('Changed after backup');await page.getByLabel('Notes for this scene').blur();
 await page.getByRole('tab',{name:/Local backups/}).click();await page.locator('.timeline-item').filter({hasText:'Feature'}).first().click();await page.getByRole('button',{name:'Restore',exact:true}).click();await page.getByRole('dialog').getByRole('button',{name:'Restore',exact:true}).click();await page.getByRole('tab',{name:/Breakdown: Feature/}).click();await expect(page.getByLabel('Notes for this scene')).toHaveValue('Backup continuity');
});
test('QA7d entity page has sequential accessible headings',async({page},info)=>{
 await fixture(page);await page.getByRole('article').getByRole('button',{name:/^Item 0/}).click();await expect(page.locator('.entity-page:visible')).toBeVisible();
 const {default:AxeBuilder}=await import('@axe-core/playwright');const result=await new AxeBuilder({page}).analyze();writeFileSync(info.outputPath('entity-axe.json'),JSON.stringify(result.violations,null,2));expect(result.violations.filter(v=>v.id==='heading-order')).toEqual([]);
});
test('QA7d review flag and element record edits can be undone',async({page})=>{
 await fixture(page);await page.getByLabel('Notes for this scene').fill('Review baseline');await page.getByLabel('Notes for this scene').blur();await page.waitForTimeout(1500);
 await page.getByRole('tab',{name:'Feature',exact:true}).click();await page.locator('.pm-script:visible .el-action').first().click();await page.keyboard.press('End');await page.keyboard.type(' A production change.');await page.keyboard.press('Control+Alt+k');
 await expect(page.getByRole('article').getByRole('alert')).toContainText('text edited');await page.getByRole('button',{name:'Mark reviewed',exact:true}).click();await expect(page.getByRole('article').getByRole('alert')).toHaveCount(0);await page.keyboard.press('Control+z');await expect(page.getByRole('article').getByRole('alert')).toContainText('text edited');
 await page.getByRole('article').getByRole('button',{name:/^Item 0/}).click();await page.getByLabel('Source',{exact:true}).fill('Rental house');await page.getByLabel('Source',{exact:true}).blur();await page.keyboard.press('Control+z');await expect(page.getByLabel('Source',{exact:true})).toHaveValue('');await page.keyboard.press('Control+Shift+z');await expect(page.getByLabel('Source',{exact:true})).toHaveValue('Rental house');
});
test('QA7d keyboard selects a local backup for restoration',async({page},info)=>{
 await page.clock.install();await fixture(page);await page.clock.fastForward(21000);await page.keyboard.press('Control+p');await page.getByPlaceholder('Type a command…').fill('Open local backups');await page.keyboard.press('Enter');
 const row=page.locator('.timeline-item').filter({hasText:'Feature'}).first();await expect(row).toBeVisible();// builder: B61 puts preview on a button beside Delete, so focus that control.
 await row.getByRole('button').first().focus();await page.keyboard.press('Enter');await page.screenshot({path:info.outputPath('backup-keyboard.png')});await expect(page.getByRole('button',{name:'Restore',exact:true})).toBeVisible();
});
test('QA7d mouse drag tags four production categories',async({page})=>{
 await fixture(page);await page.getByRole('tab',{name:'Feature',exact:true}).click();if(!await page.getByRole('button',{name:/Breakdown mode/}).isVisible()){await page.keyboard.press('Control+p');await page.getByPlaceholder('Type a command…').fill('Toggle breakdown mode');await page.keyboard.press('Enter');}
 for(const [word,category] of [['Crew','Cast'],['prepares','Props'],['the','Wardrobe'],['room','Vehicles']]){
 const rect=await page.locator('.pm-script:visible .el-action').first().evaluate((el,word)=>{const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);for(let n=walker.nextNode();n;n=walker.nextNode()){const i=n.textContent!.indexOf(word);if(i<0)continue;const r=document.createRange();r.setStart(n,i);r.setEnd(n,i+word.length);const b=r.getBoundingClientRect();return {x:b.x,y:b.y,w:b.width,h:b.height};}throw Error('Missing word');},word);
 await page.mouse.move(rect.x+1,rect.y+rect.h/2);await page.mouse.down();await page.mouse.move(rect.x+rect.w-1,rect.y+rect.h/2,{steps:12});await page.mouse.up();await page.getByRole('dialog',{name:'Breakdown tagger'}).getByRole('button',{name:`Tag as ${category}`,exact:true}).click();
 }
 await expect(page.locator('.pm-script:visible .tag')).toHaveCount(7);
});
