import {test,expect} from '@playwright/test';
import {asAdmin} from './helpers';

test('QA15a alternating fixed JSON and FDX exports preserve two target scripts without recovery duplication',async({page},info)=>{
 await asAdmin(page);
 const {project}=await(await page.request.post('/api/projects',{data:{name:'QA15a adapter stress'}})).json();
 const raw={meta:{template:'feature',tags:[{id:'tag',name:'Lamp',category:'props',color:'#123456',element:true}],production:{version:1,scenes:[{scene:0,notes:'LIVE NOTE',items:[{name:'Coat',category:'wardrobe'}]}],removed:[{sceneId:'gone|%scene',notes:'RECOVERY NOTE'}]}},blocks:[{kind:'line',id:'scene',type:'scene',runs:[{text:'INT. ROOM - DAY'}]},{kind:'line',id:'action',type:'action',runs:[{text:'Lamp',tags:['tag']}]}]};
 const upload=await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'Source.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(raw))}}});expect(upload.ok()).toBe(true);const {document}=await upload.json();
 await page.goto(`/p/${project.id}/d/${document.id}`);await expect(page.locator('.pm-script:visible')).toBeVisible();
 const saved:Record<string,Buffer>={};for(const format of ['json','fdx'])saved[format]=await(await page.request.get(`/api/docs/${document.id}/export/${format}`)).body();
 const clone=await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'Other.json',mimeType:'application/json',buffer:saved.json}}});expect(clone.ok()).toBe(true);const other=(await clone.json()).document;
 for(const target of [document,other])for(const format of ['fdx','json','fdx','json','fdx']){
  const response=await page.request.post(`/api/docs/${target.id}/import`,{multipart:{file:{name:'Again.'+format,mimeType:'application/octet-stream',buffer:saved[format]}}});expect(response.ok()).toBe(true);
  const data=(await(await page.request.get(`/api/docs/${target.id}/export/json`)).json()).document;
  expect(data.meta.tags).toEqual(expect.arrayContaining([expect.objectContaining({name:'Lamp',category:'props'})]));
  const prod=data.meta.production;expect(prod.scenes).toHaveLength(1);expect(prod.scenes[0]).toMatchObject({notes:'LIVE NOTE',items:[expect.objectContaining({name:'Coat'})]});
  expect(prod.removed).toHaveLength(1);expect(prod.removed[0]).toMatchObject({sceneId:'gone|%scene',notes:'RECOVERY NOTE'});
 }
 await page.reload();await expect(page.locator('.pm-script:visible')).toBeVisible();await page.keyboard.press('Control+Alt+k');
 await expect(page.getByRole('textbox',{name:'Notes for this scene',exact:true})).toHaveValue('LIVE NOTE');
 await page.screenshot({path:info.outputPath('mixed-format-adapter-roundtrips.png'),fullPage:true});
});
