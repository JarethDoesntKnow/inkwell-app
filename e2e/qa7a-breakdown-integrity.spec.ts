import {test,expect,type Page} from '@playwright/test';
import {asAdmin} from './helpers';
import {unzipSync,strFromU8} from 'fflate';
async function fixture(page:Page, empty=false){
 await asAdmin(page);const {project}=await(await page.request.post('/api/projects',{data:{name:`QA7a ${Date.now()}`}})).json();
 const script={meta:{template:'feature',lang:'en',production:{version:1,scenes:[{scene:0,notes:'SOURCE CONTINUITY',items:[{category:'cast',name:'REMOTE'}]}],characters:[{id:'remote',name:'REMOTE',actor:'Alex',notes:'Record continuity'}]}},blocks:[{kind:'line',id:'first',type:'scene',runs:[{text:'INT. FIRST - DAY'}]},{kind:'line',id:'a',type:'action',runs:[{text:'Quiet.'}]},{kind:'line',id:'second',type:'scene',runs:[{text:'EXT. SECOND - NIGHT'}]},{kind:'line',id:'b',type:'action',runs:[{text:'Rain.'}]}]};
 if(empty)delete (script.meta as any).production;
 const {document}=await(await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'Integrity.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(script))}}})).json();
 await page.goto(`/p/${project.id}/d/${document.id}`);
 // builder: Wait for the editor to accept input before dispatching screenplay edits.
 await expect(page.locator('.pm-script[contenteditable="true"]:not([inert]):visible')).toBeVisible();
 return {project,document};
}
for(const format of ['json','fdx'])test(`QA7a server ${format} retains record of manually added cast`,async({page})=>{
 const {document}=await fixture(page);
 const data=await(await page.request.get(`/api/docs/${document.id}/export/${format}`)).text();
 expect(data).toContain('REMOTE');expect(data).toContain('Record continuity');expect(data).toContain('Alex');
});
for(const operation of ['Discard','Move'])test(`QA7a user can undo ${operation.toLowerCase()} without losing notes`,async({page},info)=>{
 await fixture(page);await page.keyboard.press('Control+Alt+k');
 await expect(page.getByLabel('Notes for this scene')).toHaveValue('SOURCE CONTINUITY');
 await page.getByRole('tab',{name:'Integrity',exact:true}).first().click();
 await page.locator('.pm-script:visible').evaluate(root=>{const v=(root as any).inkView;let end=0;v.state.doc.forEach((n:any,pos:number)=>{if(n.textContent.includes('EXT. SECOND'))end=pos;});if(!end)throw Error('second scene missing');v.dispatch(v.state.tr.delete(0,end));});
 await page.keyboard.press('Control+Alt+k');
 const scenes=page.getByRole('navigation',{name:'Scenes'});
 await scenes.getByRole('button').filter({hasText:/INT. FIRST|Deleted scene/}).click();
 const orphan=page.getByRole('article',{name:'Breakdown of a deleted scene'});
 await expect(orphan).toContainText('SOURCE CONTINUITY');
 if(operation==='Move')await orphan.getByLabel('Move to scene').selectOption({label:'1. EXT. SECOND - NIGHT'});
 await orphan.getByRole('button',{name:operation,exact:true}).click();
 await page.keyboard.press('Control+z');
 await scenes.getByRole('button').filter({hasText:/INT. FIRST|Deleted scene/}).click();
 await page.screenshot({path:info.outputPath(`undo-${operation}.png`),fullPage:true});
 await expect(orphan).toContainText('SOURCE CONTINUITY');
});

for(const legacy of [false,true])test(`QA7a ${legacy?'legacy':'current empty'} local backup restore handles sheets`,async({page},info)=>{
 await page.clock.install();const {document}=await fixture(page,true);await page.keyboard.press('Control+Alt+k');
 await page.clock.fastForward(21000);
 await expect.poll(()=>page.evaluate(async()=>new Promise<number>((resolve)=>{const r=indexedDB.open('inkwell-local-backups',1);r.onsuccess=()=>{const q=r.result.transaction('backups').objectStore('backups').count();q.onsuccess=()=>resolve(q.result);};}))).toBeGreaterThan(0);
 if(legacy)await page.evaluate(async()=>new Promise<void>((resolve)=>{const r=indexedDB.open('inkwell-local-backups',1);r.onsuccess=()=>{const tx=r.result.transaction('backups','readwrite');const s=tx.objectStore('backups');const q=s.getAll();q.onsuccess=()=>{for(const b of q.result){delete b.script.meta.production;s.put(b);}};tx.oncomplete=()=>resolve();};}));
 await page.getByLabel('Notes for this scene').fill('ADDED AFTER BACKUP');await page.getByLabel('Notes for this scene').blur();
 await expect.poll(async()=>(await page.request.get(`/api/docs/${document.id}/breakdown/scenes.csv`)).text()).toContain('ADDED AFTER BACKUP');
 await page.keyboard.press('Control+p');await page.getByPlaceholder('Type a command…').fill('Open local backups');await page.keyboard.press('Enter');
 await page.locator('.timeline-item').filter({hasText:'Integrity'}).first().click();await page.getByRole('button',{name:'Restore',exact:true}).click();await page.getByRole('dialog').getByRole('button',{name:'Restore',exact:true}).click();
 await page.screenshot({path:info.outputPath(`restore-${legacy?'legacy':'empty'}.png`),fullPage:true});
 const csv=async()=>(await page.request.get(`/api/docs/${document.id}/breakdown/scenes.csv`)).text();
 if(legacy)await expect.poll(csv).toContain('ADDED AFTER BACKUP');else await expect.poll(csv).not.toContain('ADDED AFTER BACKUP');
});

test('QA7a never-reviewed deleted sheet does not show a review warning',async({page})=>{
 await fixture(page);await page.locator('.pm-script:visible').evaluate(root=>{const v=(root as any).inkView;let end=0;v.state.doc.forEach((n:any,pos:number)=>{if(n.textContent.includes('EXT. SECOND'))end=pos;});v.dispatch(v.state.tr.delete(0,end));});
 await page.keyboard.press('Control+Alt+k');
 await expect(page.getByRole('navigation',{name:'Scenes'}).getByText('Removed from the script')).toBeVisible();
 await expect(page.locator('.stale-banner')).toHaveCount(0);
});

test('QA7a server backup script JSON retains manual cast records',async({page})=>{
 const {document}=await fixture(page);const res=await page.request.post('/api/admin/backups');expect(res.ok()).toBe(true);const b=await res.json();
 const zip=unzipSync(await(await page.request.get(`/api/admin/backups/${b.file}`)).body());const key=Object.keys(zip).find(k=>k.endsWith(`-${document.id}.json`));expect(key).toBeTruthy();expect(strFromU8(zip[key!])).toContain('Record continuity');
});
