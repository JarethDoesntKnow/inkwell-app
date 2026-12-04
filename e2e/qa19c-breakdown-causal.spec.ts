import {test,expect} from '@playwright/test';
import {asAdmin,newUserContext} from './helpers';
import * as Y from 'yjs';
import {HocuspocusProvider} from '@hocuspocus/provider';
import WebSocket from 'ws';

test('QA19c editor self-superseding ancestor cannot remove honest element notes from JSON export',async({page,browser},info)=>{
 await asAdmin(page);
 const {project:p}=await page.request.post('/api/projects',{data:{name:'QA19c causal robustness'}}).then(r=>r.json());
 const {document:d}=await page.request.post(`/api/projects/${p.id}/import`,{multipart:{file:{name:'causal.fountain',mimeType:'text/plain',buffer:Buffer.from('INT. ROOM - DAY\n\nLamp waits.')}}}).then(r=>r.json());
 await page.goto(`/p/${p.id}/d/${d.id}`);await expect(page.locator('.pm-script:visible')).toContainText('Lamp waits.');
 const email=`qa19c-${Date.now()}@example.com`,member=await newUserContext(browser,'QA19c editor',email);
 await page.request.post(`/api/projects/${p.id}/members`,{data:{email,role:'editor'}});
 const connect=async(pag:any)=>{
  const token=(await pag.context().cookies()).find((c:any)=>c.name.includes('session'))!.value;
  const y=new Y.Doc(),provider=new HocuspocusProvider({url:`ws://localhost:${process.env.E2E_PORT}/collab`,name:`project:${p.id}`,document:y,token,WebSocketPolyfill:WebSocket});
  await expect.poll(()=>provider.isSynced).toBe(true);return {y,provider};
 };
 const owner=await connect(page),editor=await connect(member.page);
 try{
  const id='props:qa19c-lamp',a=`${id}|notes|${owner.y.clientID}`,b=`${id}|notes|${editor.y.clientID}`;
  owner.y.getMap('elements').set(id,{name:'Lamp',category:'props'});
  const script=await page.request.get(`/api/docs/${d.id}/script`).then(r=>r.json());
  owner.y.getMap('breakdown').set(`${d.id}|${script.script.blocks[0].id}|i|${id}`,{name:'Lamp',category:'props',elementId:id});
  owner.y.getMap('elementFields').set(a,{v:'HONEST_QA19C_NOTE',t:'10'});
  const exported=()=>page.request.get(`/api/docs/${d.id}/export/json`).then(r=>r.text());
  await expect.poll(exported).toContain('HONEST_QA19C_NOTE');
  await expect.poll(()=>editor.y.getMap('elementFields').has(a)).toBe(true);
  editor.y.getMap('elementFields').set(b,{v:'hostile',t:'11',sup:{w:a,t:'10'},ancestors:[{w:b,t:'11'}]});
  await expect.poll(()=>owner.y.getMap('elementFields').has(b)).toBe(true);
  await page.waitForTimeout(300);
  expect((await page.request.post('/api/admin/backups')).status()).toBe(200);
  await page.keyboard.press('Control+Alt+k');await page.screenshot({path:info.outputPath('causal-sheet.png'),fullPage:true});
  expect(await exported()).toMatch(/HONEST_QA19C_NOTE|hostile/);
 }finally{owner.provider.destroy();editor.provider.destroy();owner.y.destroy();editor.y.destroy();await member.ctx.close();}
});
