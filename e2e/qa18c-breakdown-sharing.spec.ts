import {test,expect} from '@playwright/test';
import {asAdmin} from './helpers';

test('QA18c share tokens cannot be repurposed through resourceId or foreign project revocation',async({page,browser},info)=>{
 await asAdmin(page);
 const make=async(name:string)=>(await page.request.post('/api/projects',{data:{name}}).then(r=>r.json())).project.id;
 const p=await make('QA18c Crew'),q=await make('QA18c private');
 const doc=async(pid:string,name:string)=>(await page.request.post(`/api/projects/${pid}/import`,{multipart:{file:{name:'crew.fountain',mimeType:'text/plain',buffer:Buffer.from(`INT. ${name} - DAY\n\nPRIVATE_ACTION_${name}\n`)}}}).then(r=>r.json())).document.id;
 const d=await doc(p,'PUBLIC'),other=await doc(q,'SECRET');
 const r=await page.request.post(`/api/projects/${p}/share-links`,{data:{kind:'breakdown',docId:d,resourceId:other,label:'<img src=x onerror=alert(1)>'}});
 expect(r.status()).toBe(200);const {link}=await r.json();
 const anon=await browser.newContext();try{
 const a=await anon.newPage();const response=await a.request.get(`/api/public/share/${link.token}`);
 expect(response.headers()['cache-control']).toBe('no-store');expect(response.headers()['referrer-policy']).toBe('no-referrer');
 const body=await response.text();expect(body).toContain('PUBLIC');expect(body).not.toContain('SECRET');expect(body).not.toContain('PRIVATE_ACTION');
 expect((await page.request.delete(`/api/projects/${q}/share-links/${link.token}`)).status()).toBe(404);
 expect((await a.request.get(`/api/public/share/${link.token}`)).status()).toBe(200);
 await a.goto(`/share/${link.token}`);await expect(a.getByRole('article')).toContainText('PUBLIC');expect(await a.locator('img').count()).toBe(0);
 await a.screenshot({path:info.outputPath('public-share-scope.png'),fullPage:true});
 await page.request.delete(`/api/docs/${d}`);
 const deleted=await a.request.get(`/api/public/share/${link.token}`),unknown=await a.request.get('/api/public/share/'+'a'.repeat(32));
 expect(deleted.status()).toBe(404);expect(await deleted.text()).toBe(await unknown.text());
 }finally{await anon.close();}
});

test('QA18c editor socket keeps runaway counters inert without rewriting accepted counters or damaging exports',async({page,browser})=>{
 test.setTimeout(300_000); // builder: two whole-instance backups late in a full run
 const Y=await import('yjs');const {HocuspocusProvider}=await import('@hocuspocus/provider');const {default:WebSocket}=await import('ws');
 const {newUserContext}=await import('./helpers');
 await asAdmin(page);const {project:p}=await page.request.post('/api/projects',{data:{name:'QA18c counter guard'}}).then(r=>r.json());
 const {document:d}=await page.request.post(`/api/projects/${p.id}/import`,{multipart:{file:{name:'counter.fountain',mimeType:'text/plain',buffer:Buffer.from('INT. ROOM - DAY\n\nLamp waits.')}}}).then(r=>r.json());
 const email=`qa18c-${Date.now()}@example.com`,member=await newUserContext(browser,'QA18c editor',email);
 await page.request.post(`/api/projects/${p.id}/members`,{data:{email,role:'editor'}});
 const token=(await member.ctx.cookies()).find(c=>c.name.includes('session'))!.value;
 const y=new Y.Doc(),provider=new HocuspocusProvider({url:`ws://localhost:${process.env.E2E_PORT}/collab`,name:`project:${p.id}`,document:y,token,WebSocketPolyfill:WebSocket});
 try{
 await expect.poll(()=>provider.isSynced).toBe(true);
 const fields=y.getMap<any>('elementFields');
 y.getMap('elements').set('props:qa18c',{name:'Lamp',category:'props'});
 fields.set('props:qa18c|notes|1',{v:'KEPT_QA18C',t:'9'.repeat(40)});
 fields.set('props:qa18c|notes|2',{v:'DROP_QA18C',t:'9'.repeat(10002)});
 // builder: counters are retained unchanged; oversized counters are inert in readers.
 // builder: a whole-instance backup late in a full run covers hundreds of test projects and can take well over 5 s.
 await expect.poll(async()=> (await page.request.post('/api/admin/backups',{timeout:120_000})).status(),{timeout:120_000}).toBe(200);
 expect(fields.get('props:qa18c|notes|2')).toEqual({v:'DROP_QA18C',t:'9'.repeat(10002)});
 expect(fields.get('props:qa18c|notes|1')).toEqual({v:'KEPT_QA18C',t:'9'.repeat(40)});
 for(const f of ['json','fdx','html','rtf','txt','fountain','csv','docx'])expect((await page.request.get(`/api/docs/${d.id}/export/${f}`)).status(),f).toBe(200);
 expect((await page.request.post('/api/admin/backups',{timeout:120_000})).status()).toBe(200);
 await page.goto(`/p/${p.id}/d/${d.id}`);await expect(page.locator('.pm-script:visible')).toContainText('Lamp waits.');
 }finally{provider.destroy();y.destroy();await member.ctx.close();}
});
