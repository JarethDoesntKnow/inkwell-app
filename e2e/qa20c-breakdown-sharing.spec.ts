import {test,expect} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {asAdmin} from './helpers';

test('QA20c deleting a containing folder invalidates descendant share links without affecting a sibling script',async({page,browser},info)=>{
 await asAdmin(page);
 const {project:p}=await page.request.post('/api/projects',{data:{name:'QA20c folder boundary'}}).then(r=>r.json());
 const {document:folder}=await page.request.post(`/api/projects/${p.id}/docs`,{data:{kind:'folder',name:'Crew folder'}}).then(r=>r.json());
 const make=async(name:string,parentId?:string)=>{
  const r=await page.request.post(`/api/projects/${p.id}/import`,{multipart:{...(parentId?{parentId}:{}),file:{name:`${name}.fountain`,mimeType:'text/plain',buffer:Buffer.from(`INT. ${name} - DAY\n\nPRIVATEQA20CACTION`)}}});
  expect(r.status()).toBe(200);return (await r.json()).document;
 };
 const child=await make('CHILD',folder.id),sibling=await make('SIBLING');
 await page.goto(`/p/${p.id}/d/${child.id}`);await expect(page.locator('.pm-script:visible')).toContainText('PRIVATEQA20CACTION');
 // builder: Wait for the workspace and target the Breakdown action instead of the global Share button.
 await expect(page.locator('.pm-script[contenteditable="true"]:not([inert]):visible')).toBeVisible();
 await page.keyboard.press('Control+Alt+k');
 const share=page.locator('.panel.breakdown').getByRole('button',{name:'Share',exact:true});
 await expect(share).toBeVisible();await share.click();await expect(page.getByRole('dialog')).toBeVisible();await page.keyboard.press('Escape');
 const link=async(docId:string)=>(await page.request.post(`/api/projects/${p.id}/share-links`,{data:{kind:'breakdown',docId,label:'<script>window.qa20c=1</script>'}}).then(r=>r.json())).link;
 const a=await link(child.id),b=await link(sibling.id),anon=await browser.newContext();
 try{
  const crew=await anon.newPage();await crew.goto(`/share/${a.token}`);await expect(crew.getByRole('article')).toContainText('CHILD');
  expect(await crew.getByRole('main').textContent()).not.toContain('PRIVATEQA20CACTION');
  expect(await crew.evaluate(()=>(window as any).qa20c)).toBeUndefined();
  await crew.screenshot({path:info.outputPath('crew-before-folder-delete.png'),fullPage:true});
  expect((await page.request.delete(`/api/docs/${folder.id}`)).status()).toBe(200);
  const missing=await crew.request.get('/api/public/share/'+'Z'.repeat(32));
  const deleted=await crew.request.get(`/api/public/share/${a.token}`);expect(deleted.status()).toBe(404);expect(await deleted.text()).toBe(await missing.text());
  expect((await crew.request.get(`/api/public/share/${b.token}`)).status()).toBe(200);
  await crew.reload();await expect(crew.getByRole('heading',{name:'Link not available'})).toBeVisible();
  await crew.setViewportSize({width:390,height:844});
  for(const colorScheme of ['light','dark'] as const){await crew.emulateMedia({colorScheme});expect((await new AxeBuilder({page:crew}).analyze()).violations).toEqual([]);}
  await crew.screenshot({path:info.outputPath('crew-after-folder-delete.png'),fullPage:true});
 }finally{await anon.close();}
});

test('QA20c scalar and array bodies receive 4xx across authenticated mutating JSON routes',async({page})=>{
 await asAdmin(page);
 const {project:p}=await page.request.post('/api/projects',{data:{name:'QA20c body boundary'}}).then(r=>r.json());
 const {document:d}=await page.request.post(`/api/projects/${p.id}/docs`,{data:{kind:'script',name:'Body script'}}).then(r=>r.json());
 const {group:g}=await page.request.post('/api/groups',{data:{name:'QA20c group'}}).then(r=>r.json());
 const user=(await page.request.get('/api/me').then(r=>r.json())).user;
 const routes=[['POST','/api/projects'],['PATCH',`/api/projects/${p.id}`],['POST',`/api/projects/${p.id}/unlock`],['POST',`/api/projects/${p.id}/members`],['PATCH',`/api/projects/${p.id}/members/${user.id}`],['POST',`/api/projects/${p.id}/invites`],['POST',`/api/projects/${p.id}/docs`],['PATCH',`/api/docs/${d.id}`],['POST',`/api/docs/${d.id}/release-orphan-lock`],['POST',`/api/docs/${d.id}/export/pdf-batch`],['POST',`/api/docs/${d.id}/restore`],['POST',`/api/docs/${d.id}/snapshots`],['POST',`/api/docs/${d.id}/revisions/decide`],['POST',`/api/docs/${d.id}/translate`],['POST','/api/tts'],['POST',`/api/projects/${p.id}/share-links`],['POST','/api/notifications/read'],['PUT','/api/goals'],['POST','/api/progress'],['POST','/api/groups'],['PATCH',`/api/groups/${g.id}`],['POST',`/api/groups/${g.id}/members`],['POST','/api/admin/users'],['PATCH',`/api/admin/users/${user.id}`],['PATCH','/api/admin/settings'],['PATCH','/api/me']];
 for(const [method,url] of routes)for(const data of ['null','[]','123','"text"','true']){
  const r=await page.request.fetch(url,{method,data,headers:{'content-type':'application/json'}});
  expect(r.status(),`${method} ${url} ${data}`).toBeGreaterThanOrEqual(400);expect(r.status(),`${method} ${url} ${data}`).toBeLessThan(500);
 }
});
