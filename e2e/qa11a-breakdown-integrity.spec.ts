import {test, expect} from '@playwright/test';
import {unzipSync} from 'fflate';
import {asAdmin} from './helpers';
for (const source of ['route','dialog','backup'] as const) for (const format of ['json','fdx'] as const) test(`QA11a ${source} ${format} preserves renamed tag when creation name is reused`, async ({page},info)=>{
 await asAdmin(page);
 const {project}=await (await page.request.post('/api/projects',{data:{name:`QA11a ${source} ${format}`}})).json();
 const raw={meta:{template:'feature',production:{version:1,scenes:[],elements:{'props:alpha':{name:'Alpha',category:'props'}}},tags:[{id:'t',elementId:'props:alpha',name:'Alpha',category:'props',element:true,color:'#fff'}]},blocks:[{kind:'line',id:'scene',type:'scene',runs:[{text:'INT. ROOM - DAY'}]},{kind:'line',id:'action',type:'action',runs:[{text:'Alpha',tags:['t']}]}]};
 const {document}=await (await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'Identity.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(raw))}}})).json();
 await page.goto(`/p/${project.id}/d/${document.id}`);await expect(page.locator('.pm-script:visible')).toBeVisible();
 await page.keyboard.press('Control+Alt+k');
 await page.getByRole('button',{name:'Alpha',exact:true}).click();
 await page.getByLabel('Element name',{exact:true}).fill('Bravo');await page.getByLabel('Element name',{exact:true}).blur();
 await expect(page.getByLabel('Element name',{exact:true})).toHaveValue('Bravo');
 await page.keyboard.press('Control+Alt+k');
 const sheet=page.getByRole('article',{name:'Breakdown sheet for scene 1'});
 await sheet.getByLabel('Element to add to this scene').fill('Alpha');await sheet.getByRole('button',{name:'Add',exact:true}).click();
 await expect(sheet.getByRole('button',{name:'Bravo',exact:true})).toBeVisible();
 await expect(sheet.getByRole('button',{name:/^Alpha/})).toBeVisible();
 await page.screenshot({path:info.outputPath('before-roundtrip.png'),fullPage:true});
 let file:Buffer;
 if(source==='route') file=await (await page.request.get(`/api/docs/${document.id}/export/${format}`)).body();
 else if(source==='backup') {
 const backup=await (await page.request.post('/api/admin/backups')).json();
 const files=unzipSync(await (await page.request.get(`/api/admin/backups/${backup.file}`)).body());
 file=Buffer.from(files[Object.keys(files).find(k=>k.endsWith(`-${document.id}.${format}`))!]);
 } else {
 await page.getByRole('tab',{name:'Identity',exact:true}).first().click();
 await page.getByRole('button',{name:'Export / print',exact:true}).click();
 await page.getByRole('radio',{name:format==='fdx'?/Final Draft/:/JSON/}).click();
 const [download]=await Promise.all([page.waitForEvent('download'),page.getByRole('dialog').getByRole('button',{name:'Export',exact:true}).click()]);
 file=Buffer.concat(await (await download.createReadStream()).toArray());
 }
 const target=await (await page.request.post('/api/projects',{data:{name:'Fresh target'}})).json();
 const response=await page.request.post(`/api/projects/${target.project.id}/import`,{multipart:{file:{name:`Back.${format}`,mimeType:'application/octet-stream',buffer:file}}});expect(response.ok()).toBe(true);
 const imported=await response.json();
 const script=await (await page.request.get(`/api/docs/${imported.document.id}/script`)).json();
 expect(script.script.meta.tags.find((t:any)=>t.element===true)?.name).toBe('Bravo');
});

test('QA11a project duplicate retains imported removed-scene origins',async({page})=>{
 await asAdmin(page);
 const {project}=await (await page.request.post('/api/projects',{data:{name:'QA11a orphan duplicate'}})).json();
 const raw={meta:{template:'feature',production:{version:1,scenes:[],removed:[{sceneId:'live',notes:'Recover me'}]}},blocks:[{kind:'line',id:'live',type:'scene',runs:[{text:'INT. LIVE - DAY'}]}]};
 const {document}=await (await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'Orphan.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(raw))}}})).json();
 await page.goto(`/p/${project.id}/d/${document.id}`);await expect(page.locator('.pm-script:visible')).toBeVisible();
 const {project:copy}=await (await page.request.post(`/api/projects/${project.id}/duplicate`)).json();
 const details=await (await page.request.get(`/api/projects/${copy.id}`)).json();
 const copied=details.project.documents.find((d:any)=>d.name==='Orphan');
 const exported=await (await page.request.get(`/api/docs/${copied.id}/export/json`)).json();
 expect(exported.document.meta.production.removed[0].sceneId).toBe('live');
});
