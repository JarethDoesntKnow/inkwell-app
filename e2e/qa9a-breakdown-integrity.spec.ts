import {test,expect} from '@playwright/test';
import {asAdmin} from './helpers';

test('QA9a local backup restores discarded deleted-scene continuity',async({page},info)=>{
 await page.clock.install();await asAdmin(page);
 const {project}=await(await page.request.post('/api/projects',{data:{name:`QA9a ${Date.now()}`}})).json();
 const script={meta:{template:'feature',lang:'en',production:{version:1,scenes:[],removed:[{notes:'IRREPLACEABLE ORPHAN CONTINUITY',items:[{category:'props',name:'Heirloom'}],snapshot:{number:'7',heading:'INT. LOST ROOM - DAY',hash:'reviewed'}}]}},blocks:[{kind:'line',id:'live',type:'scene',runs:[{text:'EXT. ROAD - DAY'}]}]};
 const {document}=await(await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'QA9aOrphan.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(script))}}})).json();
 await page.goto(`/p/${project.id}/d/${document.id}`);await expect(page.locator('.pm-script:visible')).toBeVisible();await page.keyboard.press('Control+Alt+k');
 const scenes=page.getByRole('navigation',{name:'Scenes'});
 await scenes.getByRole('button').filter({hasText:/LOST ROOM|Deleted scene/}).click();
 const orphan=page.getByRole('article',{name:'Breakdown of a deleted scene'});
 await expect(orphan).toContainText('IRREPLACEABLE ORPHAN CONTINUITY');
 await page.clock.fastForward(21000);
 await expect.poll(()=>page.evaluate(async()=>new Promise<boolean>(resolve=>{const r=indexedDB.open('inkwell-local-backups',1);r.onsuccess=()=>{const q=r.result.transaction('backups').objectStore('backups').getAll();q.onsuccess=()=>resolve(q.result.some(b=>b.script.meta.production?.removed?.some((x:any)=>x.notes==='IRREPLACEABLE ORPHAN CONTINUITY')));};}))).toBe(true);
 await orphan.getByRole('button',{name:'Discard',exact:true}).click();
 await page.keyboard.press('Control+p');await page.getByPlaceholder('Type a command…').fill('Open local backups');await page.keyboard.press('Enter');
 await page.locator('.timeline-item').filter({hasText:'QA9aOrphan'}).first().click();await page.getByRole('button',{name:'Restore',exact:true}).click();await page.getByRole('dialog').getByRole('button',{name:'Restore',exact:true}).click();
 await page.goto(`/p/${project.id}/d/${document.id}`);await expect(page.locator('.pm-script:visible')).toBeVisible();await page.keyboard.press('Control+Alt+k');
 await expect(scenes).toBeVisible();
 await page.screenshot({path:info.outputPath('orphan-after-local-restore.png'),fullPage:true});
 await expect(scenes).toContainText('Removed from the script');
});
