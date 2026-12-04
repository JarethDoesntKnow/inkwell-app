import {test,expect} from '@playwright/test';
import {asAdmin} from './helpers';

for(const format of ['json','fdx']) test(`QA4 ${format} round trip preserves manual breakdown and notes`,async({page},info)=>{
 await asAdmin(page);
 const {project}=await(await page.request.post('/api/projects',{data:{name:`QA4 ${format} ${Date.now()}`}})).json();
 const {document}=await(await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'Original.fountain',mimeType:'text/plain',buffer:Buffer.from('INT. ROOM - DAY\n\nA lamp waits.\n')}}})).json();
 await page.goto(`/p/${project.id}/d/${document.id}`);
 await expect(page.locator('.pm-script:visible')).toBeVisible();
 await page.keyboard.press('Control+Alt+k');
 const sheet=page.getByRole('article',{name:'Breakdown sheet for scene 1'});
 await sheet.getByLabel('Element to add to this scene').fill('Manual hero lamp');
 await sheet.getByRole('button',{name:'Add',exact:true}).click();
 await sheet.getByLabel('Notes for this scene').fill('Keep continuity photo');
 await sheet.getByLabel('Notes for this scene').blur();
 await expect.poll(async()=>(await page.request.get(`/api/docs/${document.id}/breakdown/scenes.csv`)).text()).toContain('Keep continuity photo');
 for(const theme of ['dark','light']){
 await page.evaluate(t=>document.documentElement.setAttribute('data-theme',t),theme);
 await page.screenshot({path:info.outputPath(`sheet-${theme}.png`),fullPage:true});
 }
 await page.setViewportSize({width:390,height:844});
 await page.screenshot({path:info.outputPath('sheet-mobile.png'),fullPage:true});
 const exported=await page.request.get(`/api/docs/${document.id}/export/${format}`);
 expect(exported.ok()).toBe(true);
 const imported=await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:`Restored.${format}`,mimeType:'application/octet-stream',buffer:await exported.body()}}});
 expect(imported.ok()).toBe(true);
 const restored=(await imported.json()).document;
 const csv=await(await page.request.get(`/api/docs/${restored.id}/breakdown/scenes.csv`)).text();
 expect.soft(csv).toContain('Manual hero lamp');
 expect.soft(csv).toContain('Keep continuity photo');
});

test('QA4 expired guest links and deleted projects deny public access',async({page,browser})=>{
 await asAdmin(page);
 const {project}=await(await page.request.post('/api/projects',{data:{name:`QA4 expiry ${Date.now()}`}})).json();
 const {document}=await(await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'Expiry.fountain',mimeType:'text/plain',buffer:Buffer.from('INT. ROOM - DAY\n\nA lamp waits.\n')}}})).json();
 const guest=await browser.newContext();
 try{
 const create=async(expiresDays?:number)=>(await(await page.request.post(`/api/projects/${project.id}/share-links`,{data:{kind:'breakdown',docId:document.id,...(expiresDays?{expiresDays}:{})}})).json()).link;
 const expired=await create(0.000000001);
 expect((await guest.request.get(`/api/public/share/${expired.token}`)).status()).toBe(404);
 const live=await create();
 expect((await guest.request.get(`/api/public/share/${live.token}`)).status()).toBe(200);
 expect((await page.request.delete(`/api/projects/${project.id}`)).ok()).toBe(true);
 expect((await guest.request.get(`/api/public/share/${live.token}`)).status()).toBe(404);
 }finally{await guest.close();}
});
