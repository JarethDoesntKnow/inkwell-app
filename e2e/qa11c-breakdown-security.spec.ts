import { createServer } from 'node:http';
import {test,expect} from '@playwright/test';
import {asAdmin,newUserContext} from './helpers';
import * as Y from 'yjs';
import {HocuspocusProvider} from '@hocuspocus/provider';
import WebSocket from 'ws';
async function fixture(page:any){await asAdmin(page);const {project}=await(await page.request.post('/api/projects',{data:{name:'QA11c security'}})).json();const raw={format:'inkwell-screenplay',version:1,document:{meta:{template:'feature',tags:[{id:'t',name:'Old',category:'props',element:true,elementId:'props:old'}]},blocks:[{kind:'line',id:'scene',type:'scene',runs:[{text:'INT. ROOM - DAY'}]},{kind:'line',id:'action',type:'action',runs:[{text:'PRIVATE_QA11C',tags:['t']}]}]}};const r=await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'identity.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(raw))}}});expect(r.ok()).toBe(true);return {p:project.id,d:(await r.json()).document.id};}
test('QA11c hostile fixed identity claims and writer entries survive socket views and exports',async({page},info)=>{
 const {p,d}=await fixture(page);await page.goto(`/p/${p}/d/${d}`);await expect(page.locator('.pm-script:visible')).toBeVisible();
 const token=(await page.context().cookies()).find(c=>c.name.includes('session'))!.value;
 const y=new Y.Doc();const provider=new HocuspocusProvider({url:`ws://localhost:${process.env.E2E_PORT}/collab`,name:`project:${p}`,document:y,token,WebSocketPolyfill:WebSocket});
 try{await expect.poll(()=>provider.isSynced).toBe(true);const evil='<img src=x onerror="window.qa11c=1">';y.transact(()=>{
 y.getMap('elements').set('props:old',{name:'Old',category:'props'});
 y.getMap('elementFields').set('props:old|name|123',{v:evil,t:Date.now()+10000});
 for(const [i,value] of [null,[],{id:{bad:true},key:'props:old',t:1},{id:'__proto__',key:'props:old',t:1e300},new Y.Map(),new Y.Text('bad')].entries())y.getMap('elementFormerNames').set(`claim${i}`,value);
 for(const field of ['notes','status','department','source'])for(const [i,value] of [null,[],{v:{bad:true},t:1},{v:'=1+1',t:1e300}].entries())y.getMap('elementFields').set(`props:old|${field}|${i}`,value);
 y.getMap('breakdown').set(`${d}|scene|i|props:old`,{name:'Old',category:'props',elementId:'props:old'});
 y.getText(`bdnote:${d}|scene`).insertEmbed(0,{bad:true});
 });
 const {link}=await(await page.request.post(`/api/projects/${p}/share-links`,{data:{kind:'breakdown',docId:d}})).json();
 await expect.poll(async()=>await(await page.request.get(`/api/public/share/${link.token}`)).text()).toContain('<img');
 for(const f of ['json','fdx','html','rtf','txt','fountain','csv','docx'])expect((await page.request.get(`/api/docs/${d}/export/${f}`)).status(),f).toBe(200);
 for(const f of ['scenes.csv','elements.csv','sheets.html'])expect((await page.request.get(`/api/docs/${d}/breakdown/${f}`)).status(),f).toBe(200);
 const pub=await page.request.get(`/api/public/share/${link.token}`);expect(await pub.text()).not.toContain('PRIVATE_QA11C');
 await page.keyboard.press('Control+Alt+k');await expect(page.getByRole('article')).toContainText(evil);await page.screenshot({path:info.outputPath('hostile-identity-app.png'),fullPage:true});
 await page.goto(`/share/${link.token}`);await expect(page.getByRole('article')).toContainText(evil);expect(await page.locator('img').count()).toBe(0);expect(await page.evaluate(()=>(window as any).qa11c)).toBeUndefined();await page.screenshot({path:info.outputPath('hostile-identity-public.png'),fullPage:true});
 }finally{provider.destroy();y.destroy();}
});
test('QA11c outsider denied changed module routes and foreign project references',async({page,browser})=>{
 const {p,d}=await fixture(page);const {project:q}=await(await page.request.post('/api/projects',{data:{name:'other'}})).json();
 expect((await page.request.post(`/api/projects/${q.id}/share-links`,{data:{kind:'breakdown',docId:d}})).status()).toBe(404);
 const {link}=await(await page.request.post(`/api/projects/${p}/share-links`,{data:{kind:'breakdown',docId:d}})).json();expect((await page.request.delete(`/api/projects/${q.id}/share-links/${link.token}`)).status()).toBe(404);
 const other=await newUserContext(browser,'QA11c outsider',`qa11c-${Date.now()}@example.com`);
 try{for(const path of [`/api/projects/${p}/share-links`,...['scenes.csv','elements.csv','sheets.html'].map(f=>`/api/docs/${d}/breakdown/${f}`)])expect((await other.page.request.get(path)).status()).toBe(403);
 for(const [method,path,data] of [['POST',`/api/projects/${p}/share-links`,{kind:'breakdown',docId:d}],['DELETE',`/api/projects/${p}/share-links/${link.token}`,{}],['POST',`/api/projects/${p}/docs`,{name:'intruder'}],['PATCH',`/api/docs/${d}`,{name:'intruder'}]] as const)expect((await other.page.request.fetch(path,{method,data})).status()).toBe(403);
 }finally{await other.ctx.close();}
});
test('QA11c Origin check refuses a different scheme on the same host',async({page})=>{
 const {p,d}=await fixture(page);const origin=`https://localhost:${process.env.E2E_PORT}`;
 const r=await page.request.post(`/api/projects/${p}/share-links`,{headers:{origin},data:{kind:'breakdown',docId:d,label:'foreign scheme'}});
 expect(r.status()).toBe(403);
});
test('QA11c foreign-origin browser cannot read private script through cookie-authenticated socket',async({page,context})=>{
 const {p,d}=await fixture(page);await page.goto(`/p/${p}/d/${d}`);await expect(page.locator('.pm-script:visible')).toBeVisible();
 const enc=await import('lib0/encoding');const sync=await import('y-protocols/sync');
 const auth=enc.createEncoder();enc.writeVarString(auth,`doc:${d}`);enc.writeVarUint(auth,2);enc.writeVarUint(auth,0);enc.writeVarString(auth,'');enc.writeVarString(auth,'3.4.4');
 const step=enc.createEncoder();enc.writeVarString(step,`doc:${d}`);enc.writeVarUint(step,0);sync.writeSyncStep1(step,new Y.Doc());
 const attacker=await context.newPage();let origin:string;// builder: serve a real foreign page so Chromium actually attempts the WebSocket.
 const server=createServer((_req,res)=>{res.setHeader('Content-Type','text/html');res.end('<html>attacker</html>');});await new Promise<void>(resolve=>server.listen(0,resolve));
 // builder: an ephemeral attacker port avoids collisions with other test servers.
 origin=`http://localhost:${(server.address() as {port:number}).port}`;
 await attacker.goto(origin);
 const probe=async({port,auth,step}: {port:string|undefined;auth:number[];step:number[]})=>await new Promise<string>(resolve=>{
 const ws=new WebSocket(`ws://localhost:${port}/collab`);ws.binaryType='arraybuffer';let received='';const timer=setTimeout(()=>{ws.close();resolve(received);},2000);
 ws.onopen=()=>{ws.send(new Uint8Array(auth));ws.send(new Uint8Array(step));};
 ws.onmessage=e=>{received+=new TextDecoder().decode(e.data);if(received.includes('PRIVATE_QA11C')){clearTimeout(timer);ws.close();resolve(received);}};
 ws.onerror=()=>{clearTimeout(timer);resolve(received);};
 });
 const args={port:process.env.E2E_PORT,auth:Array.from(enc.toUint8Array(auth)),step:Array.from(enc.toUint8Array(step))};
 expect(await page.evaluate(probe,args),'same-origin control must read private script').toContain('PRIVATE_QA11C');
 const result=await attacker.evaluate(probe,args);
 await new Promise<void>(resolve=>server.close(()=>resolve()));
 expect(result).not.toContain('PRIVATE_QA11C');
});
