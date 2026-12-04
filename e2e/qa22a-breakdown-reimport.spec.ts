import {test,expect} from '@playwright/test';
import {asAdmin} from './helpers';
test.use({serviceWorkers:'block'});

// B55/B73: what a person removes or clears on a sheet after importing a file stays removed when the same file is imported again
for (const kind of ['json','fdx'] as const) test(`QA22a ${kind} re-import keeps an item removed and notes cleared after the first import`,async({page},info)=>{
 await asAdmin(page);
 const {project}=await(await page.request.post('/api/projects',{data:{name:`QA22a reimport ${kind}`}})).json();
 const raw={meta:{template:'feature',production:{version:1,scenes:[{scene:0,notes:'FILE NOTE',items:[{category:'sfx',name:'Rain machine'}]}]}},blocks:[{kind:'line',id:'s',type:'scene',runs:[{text:'INT. ROOM - DAY'}]},{kind:'line',id:'a',type:'action',runs:[{text:'Rain on the window.'}]}]};
 const upload=await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'Rain.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(raw))}}});expect(upload.ok()).toBe(true);
 const {document}=await upload.json();
 const saved=await(await page.request.get(`/api/docs/${document.id}/export/${kind}`)).body();
 const reimport=async()=>expect((await page.request.post(`/api/docs/${document.id}/import`,{multipart:{file:{name:`Saved.${kind}`,mimeType:kind==='json'?'application/json':'application/xml',buffer:saved}}})).ok()).toBe(true);
 await reimport();
 await page.goto(`/p/${project.id}/d/${document.id}`);await expect(page.locator('.pm-script:visible')).toContainText('Rain on the window');
 await page.keyboard.press('Control+Alt+k');await expect(page.getByText('Loading breakdown…')).toHaveCount(0);
 const sheet=page.getByRole('article',{name:'Breakdown sheet for scene 1'});
 await expect(sheet.getByRole('textbox',{name:'Notes for this scene'})).toHaveValue('FILE NOTE');
 await sheet.getByRole('button',{name:'Remove Rain machine from this scene'}).click();
 await sheet.getByRole('textbox',{name:'Notes for this scene'}).fill('');await sheet.getByRole('textbox',{name:'Notes for this scene'}).blur();
 await expect.poll(async()=>JSON.stringify((await(await page.request.get(`/api/docs/${document.id}/export/json`)).json()).document.meta.production?.scenes?.[0]??{})).not.toContain('Rain machine');
 await reimport();
 await page.waitForTimeout(1000);
 await page.screenshot({path:info.outputPath('after-reimport.png'),fullPage:true});
 const scene=(await(await page.request.get(`/api/docs/${document.id}/export/json`)).json()).document.meta.production?.scenes?.[0]??{};
 console.log('QA22a after re-import',kind,JSON.stringify(scene));
 expect(JSON.stringify(scene)).not.toContain('Rain machine');
 expect(scene.notes??'').toBe('');
});
