import {test,expect} from '@playwright/test';
import {asAdmin} from './helpers';
import {unzipSync,strFromU8} from 'fflate';
async function fixture(page:any){
 await asAdmin(page);const {project}=await(await page.request.post('/api/projects',{data:{name:`QA6a ${Date.now()}`}})).json();
 const script={meta:{template:'feature',lang:'en',tags:[{id:'tag',name:'Tagged lamp',category:'props',element:true,color:'#abcdef'}],production:{version:1,scenes:[{scene:0,notes:'Continuity A',items:[{category:'props',name:'Manual A'}]}],elements:{'props:manual a':{name:'Manual A',category:'props',status:'Ready'}}}},blocks:[{kind:'line',type:'scene',id:'scene|%7C',runs:[{text:'INT. ROOM - DAY'}]},{kind:'line',type:'action',id:'action',runs:[{text:'Lamp',tags:['tag']}]}]};
 const upload=async(name:string,data:Buffer)=>(await(await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name,mimeType:'application/octet-stream',buffer:data}}})).json()).document;
 const document=await upload('Original.json',Buffer.from(JSON.stringify(script)));return {project,document,upload};
}

test('QA7a local backup restores sheet notes as saved',async({page},info)=>{
 const {project,document}=await fixture(page);
 await page.clock.install();
 await page.goto(`/p/${project.id}/d/${document.id}`);await expect(page.locator('.pm-script:visible')).toBeVisible();await page.keyboard.press('Control+Alt+k');
 await expect(page.getByLabel('Notes for this scene')).toHaveValue('Continuity A');
 await page.clock.fastForward(21000);
 await expect.poll(()=>page.evaluate(async()=>await new Promise<number>((resolve,reject)=>{const r=indexedDB.open('inkwell-local-backups',1);r.onsuccess=()=>{try{const q=r.result.transaction('backups').objectStore('backups').count();q.onsuccess=()=>resolve(q.result);}catch(e){reject(String(e));}};}))).toBeGreaterThan(0);
 await page.getByLabel('Notes for this scene').fill('Changed after backup');await page.getByLabel('Notes for this scene').blur();
 await expect.poll(async()=>(await page.request.get(`/api/docs/${document.id}/breakdown/scenes.csv`)).text()).toContain('Changed after backup');
 await page.keyboard.press('Control+p');await page.getByPlaceholder('Type a command…').fill('Open local backups');await page.keyboard.press('Enter');
 await page.locator('.timeline-item').filter({hasText:'Original'}).first().click();await page.getByRole('button',{name:'Restore',exact:true}).click();await page.getByRole('dialog').getByRole('button',{name:'Restore',exact:true}).click();
 await page.screenshot({path:info.outputPath('local-backup-restore.png'),fullPage:true});
 await expect.poll(async()=>(await page.request.get(`/api/docs/${document.id}/breakdown/scenes.csv`)).text()).toContain('Continuity A');
});

test('QA7a local backup saves tag definition changes without text changes',async({page})=>{
 await page.clock.install();const {project,document}=await fixture(page);
 // builder: open the imported script, or no backup of it is ever taken
 await page.goto(`/p/${project.id}/d/${document.id}`);await expect(page.locator('.pm-script:visible')).toBeVisible();
 await page.clock.fastForward(21000);
 const backups=()=>page.evaluate(async()=>new Promise<any[]>((resolve)=>{const r=indexedDB.open('inkwell-local-backups',1);r.onsuccess=()=>{const q=r.result.transaction('backups').objectStore('backups').getAll();q.onsuccess=()=>resolve(q.result);};}));
 await expect.poll(async()=>(await backups()).length).toBeGreaterThan(0);
 await page.evaluate(id=>{const c=(window as any).__inkConns.get(`doc:${id}`);const m=c.ydoc.getMap('meta');const t=m.get('tag:tag');if(!t)throw Error('missing tag');m.set('tag:tag',{...t,name:'Renamed continuity lamp'});},document.id);
 await page.clock.fastForward(301000);
 await expect.poll(async()=>(await backups()).some(b=>b.script.meta.tags?.some((t:any)=>t.name==='Renamed continuity lamp'))).toBe(true);
});
