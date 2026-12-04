import {test,expect} from '@playwright/test';
import {asAdmin} from './helpers';
import {unzipSync,strFromU8} from 'fflate';
async function fixture(page:any){
 await asAdmin(page);const {project}=await(await page.request.post('/api/projects',{data:{name:`QA6a ${Date.now()}`}})).json();
 const script={meta:{template:'feature',lang:'en',tags:[{id:'tag',name:'Tagged lamp',category:'props',element:true,color:'#abcdef'}],production:{version:1,scenes:[{scene:0,notes:'Continuity A',items:[{category:'props',name:'Manual A'}]}],elements:{'props:manual a':{name:'Manual A',category:'props',status:'Ready'}}}},blocks:[{kind:'line',type:'scene',id:'scene|%7C',runs:[{text:'INT. ROOM - DAY'}]},{kind:'line',type:'action',id:'action',runs:[{text:'Lamp',tags:['tag']}]}]};
 const upload=async(name:string,data:Buffer)=>(await(await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name,mimeType:'application/octet-stream',buffer:data}}})).json()).document;
 const document=await upload('Original.json',Buffer.from(JSON.stringify(script)));return {project,document,upload};
}

test('QA6a two scripts and project duplicate preserve isolated sheets',async({page},info)=>{
 const {project,document,upload}=await fixture(page);
 const second=await upload('Second.fountain',Buffer.from('INT. OTHER - NIGHT\n\nQuiet.'));
 expect(await(await page.request.get(`/api/docs/${second.id}/breakdown/scenes.csv`)).text()).not.toContain('Manual A');
 await page.goto(`/p/${project.id}/d/${document.id}`);await expect(page.locator('.pm-script:visible')).toBeVisible();await page.keyboard.press('Control+Alt+k');
 await expect(page.getByRole('article')).toContainText('Manual A');await page.screenshot({path:info.outputPath('integrity-sheet.png'),fullPage:true});
 const {project:copy}=await(await page.request.post(`/api/projects/${project.id}/duplicate`)).json();
 const detail=await(await page.request.get(`/api/projects/${copy.id}`)).json();
 for(const d of detail.project.documents.filter((x:any)=>x.kind==='script')){
 const csv=await(await page.request.get(`/api/docs/${d.id}/breakdown/scenes.csv`)).text();
 if(d.name==='Original'){expect(csv).toContain('Manual A');expect(csv).toContain('Continuity A');expect(csv).toContain('Tagged lamp');}else expect(csv).not.toContain('Manual A');
 }
});
for(const format of ['json','fdx'])test(`QA6a ${format} repeated replacement import retains breakdown`,async({page})=>{
 const {document}=await fixture(page);const exported=await(await page.request.get(`/api/docs/${document.id}/export/${format}`)).body();
 for(let i=0;i<2;i++)expect((await page.request.post(`/api/docs/${document.id}/import`,{multipart:{file:{name:`Replacement.${format}`,mimeType:'application/octet-stream',buffer:exported}}})).ok()).toBe(true);
 const csv=await(await page.request.get(`/api/docs/${document.id}/breakdown/scenes.csv`)).text();expect(csv).toContain('Manual A');expect(csv).toContain('Continuity A');expect(csv).toContain('Tagged lamp');
});
test('QA6a server backup JSON can restore complete breakdown',async({page})=>{
 const {document,upload}=await fixture(page);const res=await page.request.post('/api/admin/backups');expect(res.ok()).toBe(true);const b=await res.json();
 const zip=unzipSync(await(await page.request.get(`/api/admin/backups/${b.file}`)).body());
 const key=Object.keys(zip).find(k=>k.endsWith(`-${document.id}.json`))!;expect(key).toBeTruthy();
 const restored=await upload('Backup.json',Buffer.from(zip[key]));
 const csv=await(await page.request.get(`/api/docs/${restored.id}/breakdown/scenes.csv`)).text();
 expect.soft(csv).toContain('Manual A');expect.soft(csv).toContain('Continuity A');
 expect(strFromU8(zip[Object.keys(zip).find(k=>k.endsWith('/project.json')&&strFromU8(zip[k]).includes(document.id))!])).toContain('Manual A');
});
test('QA6a local backup restores sheet notes as saved',async({page},info)=>{
 const {project,document}=await fixture(page);
 await page.clock.install();
 await page.goto(`/p/${project.id}/d/${document.id}`);await expect(page.locator('.pm-script:visible')).toBeVisible();await page.keyboard.press('Control+Alt+k');
 await expect(page.getByLabel('Notes for this scene')).toHaveValue('Continuity A');
 await page.clock.fastForward(21000);
 await expect.poll(()=>page.evaluate(async()=>await new Promise<number>((resolve,reject)=>{const r=indexedDB.open('inkwell-local-backups',1);r.onsuccess=()=>{try{const q=r.result.transaction('backups').objectStore('backups').count();q.onsuccess=()=>resolve(q.result);}catch(e){reject(String(e));}};}))).toBeGreaterThan(0);
 await page.getByLabel('Notes for this scene').fill('Changed after backup');await page.getByLabel('Notes for this scene').blur();
 await expect.poll(async()=>(await page.request.get(`/api/docs/${document.id}/breakdown/scenes.csv`)).text()).toContain('Changed after backup');
 await page.keyboard.press('Control+p');await page.getByPlaceholder('Type a command…').fill('Open local backups');await page.keyboard.press('Enter');
 // builder: pick the imported script's copy (the project's starter script can be listed first)
 await page.locator('.timeline-item').filter({hasText:'Original'}).first().click();await page.getByRole('button',{name:'Restore',exact:true}).click();await page.getByRole('dialog').getByRole('button',{name:'Restore',exact:true}).click();
 await page.screenshot({path:info.outputPath('local-backup-restore.png'),fullPage:true});
 expect(await(await page.request.get(`/api/docs/${document.id}/breakdown/scenes.csv`)).text()).toContain('Continuity A');
});
