import {test,expect} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {asAdmin,newUserContext} from './helpers';
import * as Y from 'yjs';
import {HocuspocusProvider} from '@hocuspocus/provider';
import WebSocket from 'ws';

test('QA19c broad and malformed editor ancestry keeps sheets exports backups and honest neighbors readable',async({page,browser},info)=>{
 await asAdmin(page);
 const {project:p}=await page.request.post('/api/projects',{data:{name:'QA19c pointer scope'}}).then(r=>r.json());
 const {document:d}=await page.request.post(`/api/projects/${p.id}/import`,{multipart:{file:{name:'scope.fountain',mimeType:'text/plain',buffer:Buffer.from('INT. ROOM - DAY\n\nPRIVATEACTIONQA19C')}}}).then(r=>r.json());
 await page.goto(`/p/${p.id}/d/${d.id}`);await expect(page.locator('.pm-script:visible')).toContainText('PRIVATEACTIONQA19C');
 const {script}=await page.request.get(`/api/docs/${d.id}/script`).then(r=>r.json());
 const email=`qa19c-scope-${Date.now()}@example.com`,member=await newUserContext(browser,'QA19c writer',email);
 await page.request.post(`/api/projects/${p.id}/members`,{data:{email,role:'editor'}});
 const token=(await member.ctx.cookies()).find(c=>c.name.includes('session'))!.value;
 const y=new Y.Doc(),provider=new HocuspocusProvider({url:`ws://localhost:${process.env.E2E_PORT}/collab`,name:`project:${p.id}`,document:y,token,WebSocketPolyfill:WebSocket});
 try{
 await expect.poll(()=>provider.isSynced).toBe(true);
 const id='props:qa19c-scope',other='props:qa19c-neighbor',honest=`${other}|notes|1`;
 const text='<img src=x onerror="window.qa19c=1"> =SUM(A1)';
 y.transact(()=>{
  for(const [key,name] of [[id,'Lamp'],[other,'Neighbor']]){
   y.getMap('elements').set(key,{name,category:'props'});
   y.getMap('breakdown').set(`${d.id}|${script.blocks[0].id}|i|${key}`,{name,category:'props',elementId:key});
  }
  y.getMap('elementFields').set(honest,{v:'HONEST_NEIGHBOR_QA19C',t:'10'});
  y.getMap('elementFields').set(`${id}|notes|2`,{v:text,t:'11',sup:{w:honest,t:'10'},ancestors:Array.from({length:50000},()=>({w:honest,t:'10'}))});
  y.getMap('elementFields').set(`${id}|status|3`,{v:'Available',t:'12',sup:{w:[],t:{}},ancestors:[null,[],{w:honest,t:[]}]});
 });
 const shared=await page.request.post(`/api/projects/${p.id}/share-links`,{data:{kind:'breakdown',docId:d.id}});
 expect(shared.status()).toBe(200);const {link}=await shared.json();
 const exported=()=>page.request.get(`/api/docs/${d.id}/export/json`).then(r=>r.text());
 await expect.poll(exported).toContain('HONEST_NEIGHBOR_QA19C');
 for(const f of ['json','fdx','html','rtf','txt','fountain','csv','docx','pdf'])expect((await page.request.get(`/api/docs/${d.id}/export/${f}`)).status(),f).toBe(200);
 for(const f of ['scenes.csv','elements.csv','sheets.html'])expect((await page.request.get(`/api/docs/${d.id}/breakdown/${f}`)).status(),f).toBe(200);
 expect((await page.request.post('/api/admin/backups')).status()).toBe(200);
 await page.keyboard.press('Control+Alt+k');await expect(page.locator('[data-tooltip="HONEST_NEIGHBOR_QA19C"]')).toBeVisible();
 await page.screenshot({path:info.outputPath('pointer-sheet.png'),fullPage:true});
 const anon=await browser.newContext();try{
 const crew=await anon.newPage();await crew.goto(`/share/${link.token}`);
 await expect(crew.getByRole('article')).toContainText(text);await expect(crew.getByRole('article')).toContainText('HONEST_NEIGHBOR_QA19C');
 expect(await crew.locator('main img, main script').count()).toBe(0);expect(await crew.evaluate(()=>(window as any).qa19c)).toBeUndefined();
 await expect(crew.getByRole('main')).not.toContainText('PRIVATEACTIONQA19C');
 await crew.screenshot({path:info.outputPath('pointer-public.png'),fullPage:true});
 }finally{await anon.close();}
 }finally{provider.destroy();y.destroy();await member.ctx.close();}
});

test('QA19c unknown and network-failed public links pass axe at mobile width in both themes',async({page},info)=>{
 for(const theme of ['light','dark'] as const)for(const failure of ['unknown','network']){
  await page.emulateMedia({colorScheme:theme});await page.setViewportSize({width:390,height:844});
  if(failure==='network')await page.route('**/api/public/share/**',route=>route.abort());
  await page.goto('/share/'+'Z'.repeat(32));await expect(page.getByRole('heading',{name:'Link not available'})).toBeVisible();
  if(failure==='network')await expect(page.getByRole('alert')).toContainText('Check your connection and reload');
  expect((await new AxeBuilder({page}).analyze()).violations).toEqual([]);
  await page.screenshot({path:info.outputPath(`${failure}-${theme}.png`),fullPage:true});await page.unrouteAll();
 }
});
