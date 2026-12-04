import { test, expect } from '@playwright/test';
import { asAdmin, newUserContext } from './helpers';
import * as Y from 'yjs';
import { HocuspocusProvider } from '@hocuspocus/provider';
import WebSocket from 'ws';
async function fixture(page:any) {
 await asAdmin(page);
 const {project}=await(await page.request.post('/api/projects',{data:{name:'QA9c'}})).json();
 const upload=await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'secret.fountain',mimeType:'text/plain',buffer:Buffer.from('INT. ROOM - DAY\n\nPRIVATE_QA9C\n')}}});
 expect(upload.ok()).toBe(true);return {p:project.id,d:(await upload.json()).document.id};
}
test('QA9c invalid import parent is a clear 4xx',async({page})=>{
 const {p,d}=await fixture(page);
 for(const parentId of ['missing-parent', 'x'.repeat(10000)]) {
 const r=await page.request.post(`/api/projects/${p}/import`,{multipart:{parentId,file:{name:'bad-parent.fountain',mimeType:'text/plain',buffer:Buffer.from('INT. ROOM - DAY')}}});
 expect.soft(r.status(),`parent length ${parentId.length}`).toBeGreaterThanOrEqual(400);expect.soft(r.status(),'invalid parent must not cause server error').toBeLessThan(500);
 if(r.ok()){await page.goto(`/p/${p}/d/${d}`);await expect(page.locator('.pm-script:visible')).toBeVisible();expect.soft(await page.getByRole('button',{name:'Rename bad-parent',exact:true}).count(),'accepted imported document must appear in file tree').toBe(1);}
 }
});
test('QA9c same origin accepted and hostile Origin variants refused',async({page})=>{
 const {p,d}=await fixture(page);const url=`/api/projects/${p}/share-links`;
 const good=await page.request.post(url,{headers:{origin:new URL(page.url()).origin,'sec-fetch-site':'same-origin'},data:{kind:'breakdown',docId:d}});expect(good.status()).toBe(200);
 for(const origin of ['null','https://evil.example','http://localhost.evil.example','file://','garbage']) {
 const r=await page.request.post(url,{headers:{origin},data:{kind:'breakdown',docId:d}});expect(r.status(),origin).toBe(403);
 }
 for(const data of ['{', 'null','[]','true',JSON.stringify({kind:'breakdown',docId:d,label:{x:1}})]) {
 const r=await page.request.post(url,{data,headers:{'content-type':'application/json'}});expect(r.status()).toBeGreaterThanOrEqual(400);expect(r.status()).toBeLessThan(500);expect((await r.json()).error).toBeTruthy();
 }
});
test('QA9c socket hostile integrated types and 3000 aliases keep views exports and public usable',async({page},info)=>{
 const {p,d}=await fixture(page);await page.goto(`/p/${p}/d/${d}`);await expect(page.locator('.pm-script:visible')).toBeVisible();
 const {link}=await(await page.request.post(`/api/projects/${p}/share-links`,{data:{kind:'breakdown',docId:d}})).json();
 const token=(await page.context().cookies()).find(c=>c.name.includes('session'))!.value;
 const scene=(await(await page.request.get(`/api/docs/${d}/script`)).json()).script.blocks.find((b:any)=>b.type==='scene').id;
 const y=new Y.Doc();const provider=new HocuspocusProvider({url:`ws://localhost:${process.env.E2E_PORT}/collab`,name:`project:${p}`,document:y,token,WebSocketPolyfill:WebSocket});
 try {
 await expect.poll(()=>provider.isSynced).toBe(true);
 y.transact(()=>{
 for(const map of ['elements','elementFields','characters','locations','breakdown']) {y.getMap(map).set('constructor',new Y.Map([['name','<svg onload=alert(1)>']]));y.getMap(map).set('props:room',new Y.Array());}
 y.getMap('breakdown').set(`${d}|${scene}|n`,{bad:true});
 y.getMap('breakdown').set(`${d}|${scene}|i|props:a0`,{name:'A0',category:'props'});
 for(let i=0;i<3000;i++)y.getMap('elementAliases').set(`props:a${i}\u0001props:a${i+1}`,{name:`A${i+1}`,category:'props'});
 y.getText(`bdnote:${d}|${scene}`).insert(0,'n'.repeat(200000));
 });
 await page.waitForTimeout(700);
 for(const kind of ['scenes.csv','elements.csv','sheets.html'])expect((await page.request.get(`/api/docs/${d}/breakdown/${kind}`)).status()).toBe(200);
 for(const format of ['fountain','fdx','html','txt','rtf','json','csv','docx'])expect((await page.request.get(`/api/docs/${d}/export/${format}`)).status(),format).toBe(200);
 const r=await page.request.get(`/api/public/share/${link.token}`);expect(r.status()).toBe(200);expect(await r.text()).not.toContain('PRIVATE_QA9C');
 await page.keyboard.press('Control+Alt+k');await expect(page.getByRole('article')).toBeVisible();await page.screenshot({path:info.outputPath('hostile-project-breakdown.png'),fullPage:true});
 await page.goto(`/share/${link.token}`);await expect(page.getByRole('article')).toBeVisible();await page.screenshot({path:info.outputPath('hostile-project-public.png'),fullPage:true});
 expect.soft(await page.locator('.breakdown-orphan-notes').evaluate(e=>e.scrollWidth),'long socket notes must fit shared viewport').toBeLessThanOrEqual(1400);
 }finally{provider.destroy();y.destroy();}
});

test('QA9c reverse proxy origin follows PUBLIC_URL policy',async({page})=>{
 const {p,d}=await fixture(page);
 const origin=process.env.PUBLIC_URL || 'https://qa9c-proxy.example';
 const r=await page.request.post(`/api/projects/${p}/share-links`,{headers:{origin,'sec-fetch-site':'same-origin'},data:{kind:'breakdown',docId:d}});
 expect(r.status()).toBe(process.env.PUBLIC_URL ? 200 : 403);
});

test('QA9c Vite dev proxy preserves legitimate browser writes',async({page})=>{
 const {p,d}=await fixture(page);
 const {spawn}=await import('node:child_process');const port=Number(process.env.E2E_PORT)+100;
 const proc=spawn('node',['../../node_modules/vite/bin/vite.js','--config','vite.config.ts','--host','127.0.0.1','--port',String(port)],{cwd:'apps/web',env:{...process.env,INKWELL_API:`http://localhost:${process.env.E2E_PORT}`},stdio:'ignore'});
 try{
 await expect.poll(async()=>{try{return (await page.request.get(`http://localhost:${port}/api/health`)).status();}catch{return 0;}}).toBe(200);
 await page.goto(`http://localhost:${port}/p/${p}/d/${d}`);await expect(page.locator('.pm-script:visible')).toBeVisible();
 expect(await page.evaluate(async({p,d})=>(await fetch(`/api/projects/${p}/share-links`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({kind:'breakdown',docId:d})})).status,{p,d})).toBe(200);
 }finally{proc.kill();}
});

test('QA9c textless PDF error names file and recovery action',async({page})=>{
 const {p}=await fixture(page);const {PDFDocument}=await import('@cantoo/pdf-lib');const pdf=await PDFDocument.create();pdf.addPage();
 const r=await page.request.post(`/api/projects/${p}/import`,{multipart:{file:{name:'scanned-crew.pdf',mimeType:'application/pdf',buffer:Buffer.from(await pdf.save())}}});
 expect(r.status()).toBe(422);const {error}=await r.json();expect.soft(error).toContain('scanned-crew.pdf');expect(error).toMatch(/text-based PDF|save|export|choose|try/i);
});

test('QA9c outsider rejected by every changed document and project route',async({page,browser})=>{
 const {p,d}=await fixture(page);const {ctx,page:other}=await newUserContext(browser,'QA9c outsider',`qa9c-${Date.now()}@example.com`);
 try{
 for(const format of ['fountain','fdx','html','txt','rtf','json','csv','docx','pdf'])expect((await other.request.get(`/api/docs/${d}/export/${format}`)).status(),format).toBe(403);
 expect((await other.request.post(`/api/projects/${p}/duplicate`)).status()).toBe(403);
 for(const path of [`/api/projects/${p}/import`,`/api/docs/${d}/import`])expect((await other.request.post(path,{multipart:{file:{name:'evil.json',mimeType:'application/json',buffer:Buffer.from('{}')}}})).status()).toBe(403);
 }finally{await ctx.close();}
});
