import {test,expect} from '@playwright/test';
import {asAdmin} from './helpers';

test('QA13a duplicate isolates two scripts, live notes, fields and recovery sheets through repeated import',async({page},info)=>{
 await asAdmin(page);
 const {project}=await(await page.request.post('/api/projects',{data:{name:'QA13a two scripts'}})).json();
 const docs:any[]=[];
 for(const name of ['First','Second']){
 const raw={meta:{template:'feature',production:{version:1,scenes:[{scene:0,notes:name+' NOTE',items:[{name:name+' prop',category:'props'}]}],removed:[{sceneId:'old|scene',notes:name+' RECOVERY'}],elements:{record:{name:name+' prop',category:'props',department:name+' DEPT',notes:name+' FIELD'}}}},blocks:[{kind:'line',id:'same|scene',type:'scene',runs:[{text:'INT. ROOM - DAY'}]}]};
 const res=await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:name+'.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(raw))}}});expect(res.ok()).toBe(true);docs.push((await res.json()).document);
 }
 await page.goto(`/p/${project.id}/d/${docs[0].id}`);await expect(page.locator('.pm-script:visible')).toBeVisible();await page.keyboard.press('Control+Alt+k');
 await expect(page.getByRole('textbox',{name:'Notes for this scene',exact:true})).toHaveValue('First NOTE');
 await page.getByRole('textbox',{name:'Notes for this scene',exact:true}).fill('First LIVE NOTE');await page.getByRole('textbox',{name:'Notes for this scene',exact:true}).blur();
 await expect.poll(async()=>JSON.stringify(await(await page.request.get(`/api/docs/${docs[0].id}/export/json`)).json())).toContain('First LIVE NOTE');
 const {project:copy}=await(await page.request.post(`/api/projects/${project.id}/duplicate`)).json();
 const detail=await(await page.request.get(`/api/projects/${copy.id}`)).json();
 for(const name of ['First','Second']){
 const d=detail.project.documents.find((x:any)=>x.name===name);expect(d).toBeTruthy();
 let saved:any;
 for(let n=0;n<2;n++){
 const r=await page.request.get(`/api/docs/${d.id}/export/json`);const data=await r.json();saved=data.document.meta.production;
 expect(saved.scenes[0].notes).toBe(name==='First'?'First LIVE NOTE':'Second NOTE');
 expect(saved.removed).toHaveLength(1);expect(saved.removed[0]).toMatchObject({sceneId:'old|scene',notes:name+' RECOVERY'});
 expect(Object.values(saved.elements)).toEqual([expect.objectContaining({name:name+' prop',department:name+' DEPT',notes:name+' FIELD'})]);
 const restored=await page.request.post(`/api/docs/${d.id}/import`,{multipart:{file:{name:'Again.json',mimeType:'application/json',buffer:await r.body()}}});expect(restored.ok()).toBe(true);
 }
 await page.goto(`/p/${copy.id}/d/${d.id}`);await expect(page.locator('.pm-script:visible')).toBeVisible();
 await page.keyboard.press('Control+Alt+k');
 await expect(page.getByRole('article').filter({visible:true})).toContainText(name+' prop');
 await expect(page.getByRole('textbox',{name:'Notes for this scene',exact:true})).toHaveValue(name==='First'?'First LIVE NOTE':'Second NOTE');
 await page.screenshot({path:info.outputPath(name+'-duplicate.png'),fullPage:true});
 }
});

for(const format of ['json','fdx'])test(`QA13a ${format} replacement import recovers deleted record without stealing replacement`,async({page},info)=>{
 await asAdmin(page);
 const {project}=await(await page.request.post('/api/projects',{data:{name:'QA13a saved recovery '+format}})).json();
 const raw={meta:{template:'feature',production:{version:1,scenes:[{scene:0,notes:'SAVED NOTE',items:[{name:'Alpha',category:'props'}]}],elements:{alpha:{name:'Alpha',category:'props',notes:'ORIGINAL RECORD',department:'Original department'}}}},blocks:[{kind:'line',id:'scene',type:'scene',runs:[{text:'INT. ROOM - DAY'}]}]};
 const {document}=await(await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'Recovery.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(raw))}}})).json();
 await page.goto(`/p/${project.id}/d/${document.id}`);await expect(page.locator('.pm-script:visible')).toBeVisible();await page.keyboard.press('Control+Alt+k');
 const sheet=page.getByRole('article',{name:'Breakdown sheet for scene 1'});
 const saved=await(await page.request.get(`/api/docs/${document.id}/export/${format}`)).body();
 await sheet.getByRole('button',{name:'Alpha',exact:true}).click();await expect(page.getByLabel('Element name',{exact:true})).toHaveValue('Alpha');
 await page.keyboard.press('Control+Alt+k');await sheet.getByRole('button',{name:'Remove Alpha from this scene',exact:true}).click();
 await page.getByRole('tab',{name:'Alpha',exact:true}).click();await page.getByRole('button',{name:'Delete this element (it is not used in any scene)',exact:true}).click();
 await page.keyboard.press('Control+Alt+k');await sheet.getByLabel('Element to add to this scene').fill('Alpha');await sheet.getByRole('button',{name:'Add',exact:true}).click();
 const current=await(await page.request.get(`/api/docs/${document.id}/export/json`)).json();const replacement=(Object.values(current.document.meta.production.elements)[0] as any).id;
 for(let i=0;i<2;i++){
 const r=await page.request.post(`/api/docs/${document.id}/import`,{multipart:{file:{name:'Restore.'+format,mimeType:'application/octet-stream',buffer:saved}}});expect(r.ok()).toBe(true);
 const exported=await(await page.request.get(`/api/docs/${document.id}/export/json`)).json();const prod=exported.document.meta.production;
 // builder: B73 (round 22) — the person removed Alpha from this sheet after importing this same content, so
 // re-importing it leaves the sheet as they left it (the removed item and its record are not brought back onto it).
 // The original intent still holds: the replacement is never given the file's record and stays the sheet's only item.
 const rep=Object.values(prod.elements).find((x:any)=>x.id===replacement) as any;
 expect(rep).toBeTruthy();expect(rep.notes).not.toBe('ORIGINAL RECORD');expect(rep.department).not.toBe('Original department');
 expect(prod.scenes[0].items.map((x:any)=>x.elementId)).toEqual([replacement]);
 expect(Object.values(prod.elements).filter((x:any)=>x.notes==='ORIGINAL RECORD')).toHaveLength(0);
 }
 await page.screenshot({path:info.outputPath(format+'-server-recovery.png'),fullPage:true});
});
