import {test,expect} from '@playwright/test';
import {asAdmin,newUserContext} from './helpers';

async function fixture(page:any){
 await asAdmin(page);
 const {project}=await(await page.request.post('/api/projects',{data:{name:`QA5 ${Date.now()}`}})).json();
 const {document}=await(await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'Original.fountain',mimeType:'text/plain',buffer:Buffer.from('INT. ROOM - DAY\n\nA lamp waits.\n')}}})).json();
 return {project,document};
}

test('QA5 hostile delimiter in imported scene id retains imported sheet',async({page})=>{
 const {project,document}=await fixture(page);
 const exported=await(await page.request.get(`/api/docs/${document.id}/export/json`)).json();
 const script=exported.document;
 script.blocks.find((b:any)=>b.type==='scene').id='scene|part';
 // builder: Exercise the legacy production alias without the empty canonical contribution from a current export.
 delete script.meta.extensions.modules['breakdown.production'];
 script.meta.production={version:1,scenes:[{scene:0,notes:'Imported continuity note',items:[{category:'props',name:'Imported lamp'}]}]};
 const res=await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'Delimiter.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(script))}}});
 expect(res.ok()).toBe(true);const restored=(await res.json()).document;
 const csv=await(await page.request.get(`/api/docs/${restored.id}/breakdown/scenes.csv`)).text();
 expect.soft(csv).toContain('Imported continuity note');expect.soft(csv).toContain('Imported lamp');
});

test('QA5 two editors merge offline sheet additions and render themes and mobile',async({page,browser},info)=>{
 const {project,document}=await fixture(page);
 const email=`qa5-${Date.now()}@example.com`;
 const {ctx,page:other}=await newUserContext(browser,'QA5 editor',email);
 try{
 await page.request.post(`/api/projects/${project.id}/members`,{data:{email,role:'editor'}});
 for(const p of [page,other]){
 await p.goto(`/p/${project.id}/d/${document.id}`);await expect(p.locator('.pm-script:visible')).toBeVisible();
 await p.keyboard.press('Control+Alt+k');await expect(p.getByLabel('Element to add to this scene')).toBeVisible();
 }
 await ctx.setOffline(true);
 await other.getByLabel('Element to add to this scene').fill('Offline reflector');await other.getByRole('button',{name:'Add',exact:true}).click();
 await page.getByLabel('Element to add to this scene').fill('Online lamp');await page.getByRole('button',{name:'Add',exact:true}).click();
 await ctx.setOffline(false);
 for(const p of [page,other]){await expect(p.getByRole('article')).toContainText('Online lamp');await expect(p.getByRole('article')).toContainText('Offline reflector',{timeout:20000});}
 for(const theme of ['dark','light']){await page.evaluate(t=>document.documentElement.setAttribute('data-theme',t),theme);await page.screenshot({path:info.outputPath(`${theme}.png`),fullPage:true});}
 await page.setViewportSize({width:390,height:844});await page.screenshot({path:info.outputPath('mobile.png'),fullPage:true});
 expect(await page.getByLabel('Element to add to this scene').isVisible()).toBe(true);
 }finally{await ctx.close();}
});
