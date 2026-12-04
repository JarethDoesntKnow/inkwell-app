import {test,expect} from '@playwright/test';
import {asAdmin} from './helpers';

// B2/B55: re-importing an FDX export into the same script must not overwrite sheet notes written since the first import
test('QA21a FDX re-import keeps sheet notes written after the first import',async({page},info)=>{
 await asAdmin(page);
 const {project}=await(await page.request.post('/api/projects',{data:{name:'QA21a reimport notes'}})).json();
 const raw={meta:{template:'feature',production:{version:1,scenes:[{scene:0,notes:'FILE NOTE'}]}},blocks:[{kind:'line',id:'s',type:'scene',runs:[{text:'INT. ROOM - DAY'}]},{kind:'line',id:'a',type:'action',runs:[{text:'A lamp.'}]}]};
 const upload=await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'Notes.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(raw))}}});expect(upload.ok()).toBe(true);
 const {document}=await upload.json();
 const saved=await(await page.request.get(`/api/docs/${document.id}/export/fdx`)).body();
 // first FDX import into the same script
 expect((await page.request.post(`/api/docs/${document.id}/import`,{multipart:{file:{name:'Saved.fdx',mimeType:'application/xml',buffer:saved}}})).ok()).toBe(true);
 await page.goto(`/p/${project.id}/d/${document.id}`);await expect(page.locator('.pm-script:visible')).toBeVisible();
 await page.keyboard.press('Control+Alt+k');await expect(page.getByText('Loading breakdown…')).toHaveCount(0);
 const notes=page.getByRole('article',{name:'Breakdown sheet for scene 1'}).getByRole('textbox',{name:'Notes for this scene'});
 await expect(notes).toHaveValue('FILE NOTE');
 await notes.fill('Hand-written note: rain tower needs power.');await notes.blur();
 await expect.poll(async()=>(await(await page.request.get(`/api/docs/${document.id}/export/json`)).json()).document.meta.production.scenes[0].notes).toBe('Hand-written note: rain tower needs power.');
 // the same FDX file imported again
 expect((await page.request.post(`/api/docs/${document.id}/import`,{multipart:{file:{name:'Saved.fdx',mimeType:'application/xml',buffer:saved}}})).ok()).toBe(true);
 await page.waitForTimeout(800);
 await page.screenshot({path:info.outputPath('after-reimport.png'),fullPage:true});
 const exported=(await(await page.request.get(`/api/docs/${document.id}/export/json`)).json()).document.meta.production;
 const all=JSON.stringify(exported);
 expect(all).toContain('rain tower needs power');
});
