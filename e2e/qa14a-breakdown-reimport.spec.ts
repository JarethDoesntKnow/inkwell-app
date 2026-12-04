import {test,expect} from '@playwright/test';
import {asAdmin} from './helpers';

test('QA14a repeated unchanged FDX replacement must not add duplicate recovery sheets',async({page},info)=>{
 await asAdmin(page);
 const {project}=await(await page.request.post('/api/projects',{data:{name:'QA14a repeated restore'}})).json();
 const raw={meta:{template:'feature',production:{version:1,scenes:[{scene:0,notes:'CONTINUITY NOTE',items:[{name:'Lantern',category:'props'}]}]}},blocks:[{kind:'line',id:'s',type:'scene',runs:[{text:'INT. ROOM - DAY'}]}]};
 const upload=await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'Continuity.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(raw))}}});expect(upload.ok()).toBe(true);
 const {document}=await upload.json();
 await page.goto(`/p/${project.id}/d/${document.id}`);await expect(page.locator('.pm-script:visible')).toBeVisible();
 const saved=await(await page.request.get(`/api/docs/${document.id}/export/fdx`)).body();
 const counts:number[]=[];
 for(let i=0;i<3;i++){
  const r=await page.request.post(`/api/docs/${document.id}/import`,{multipart:{file:{name:'Saved.fdx',mimeType:'application/xml',buffer:saved}}});expect(r.ok()).toBe(true);
  const exported=await(await page.request.get(`/api/docs/${document.id}/export/json`)).json();
  expect(exported.document.meta.production.scenes[0].notes).toBe('CONTINUITY NOTE');
  counts.push(exported.document.meta.production.removed?.length||0);
 }
 await page.reload();await expect(page.locator('.pm-script:visible')).toBeVisible();await page.keyboard.press('Control+Alt+k');
 await expect(page.getByText('Loading breakdown…')).toHaveCount(0);await expect(page.locator('.breakdown-scene').first()).toBeVisible();
 const removedButtons=await page.locator('.breakdown-scene.removed').count();
 await page.screenshot({path:info.outputPath('repeated-fdx-recovery-sheets.png'),fullPage:true});
 await page.getByRole('button',{name:/^Elements \(/}).click();
 const row=(await page.getByRole('row',{name:/Lantern/}).first().innerText()).replace(/\s+/g,' ');
 await page.screenshot({path:info.outputPath('elements-after-reimport.png')});
 console.log('ELEMENT ROW',row);
 expect({counts,removedButtons}).toEqual({counts:[0,0,0],removedButtons:0});
});
