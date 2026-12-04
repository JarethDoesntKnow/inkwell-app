import {test,expect} from '@playwright/test';
import {asAdmin} from './helpers';
import * as Y from 'yjs';
import {HocuspocusProvider} from '@hocuspocus/provider';
import WebSocket from 'ws';
async function fixture(page:any){await asAdmin(page);const {project}=await(await page.request.post('/api/projects',{data:{name:'QA13c security'}})).json();const r=await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'private.fountain',mimeType:'text/plain',buffer:Buffer.from('INT. ROOM - DAY\n\nPRIVATE_QA13C\n')}}});expect(r.ok()).toBe(true);return {p:project.id,d:(await r.json()).document.id};}
test('QA13c nested Yjs attribute cannot wedge lock establishment',async({page},info)=>{
 const {p,d}=await fixture(page);await page.goto(`/p/${p}/d/${d}`);await expect(page.locator('.pm-script:visible')).toBeVisible();await page.screenshot({path:info.outputPath('before-nested-attribute.png')});
 const token=(await page.context().cookies()).find(c=>c.name.includes('session'))!.value;const y=new Y.Doc();const provider=new HocuspocusProvider({url:`ws://localhost:${process.env.E2E_PORT}/collab`,name:`doc:${d}`,document:y,token,WebSocketPolyfill:WebSocket});
 try{await expect.poll(()=>provider.isSynced).toBe(true);const line=y.getXmlFragment('prosemirror').get(0) as Y.XmlElement;const id=line.getAttribute('id');
 y.transact(()=>{const a=new Y.Map();a.set('toJSON',null);line.setAttribute('custom',a as any);line.setAttribute('lockedBy','another-user');});await page.waitForTimeout(1000);
 expect((await page.request.get('/api/health')).status()).toBe(200);
 const r=await page.request.get(`/api/docs/${d}/script`);expect(r.status()).toBe(200);
 // A second legitimate connection must still load and enforce this lock.
 const other=new Y.Doc();const second=new HocuspocusProvider({url:`ws://localhost:${process.env.E2E_PORT}/collab`,name:`doc:${d}`,document:other,token,WebSocketPolyfill:WebSocket});
 try{await expect.poll(()=>second.isSynced).toBe(true);const target=other.getXmlFragment('prosemirror').toArray().find((n:any)=>n.getAttribute('id')===id) as Y.XmlElement;target.delete(0,target.length);target.insert(0,[new Y.XmlText('BYPASS_QA13C')]);await page.waitForTimeout(700);expect(await(await page.request.get(`/api/docs/${d}/script`)).text()).not.toContain('BYPASS_QA13C');}finally{second.destroy();other.destroy();}
 }finally{provider.destroy();y.destroy();}
});
test('QA13c snapshot references cannot cross documents or projects',async({page})=>{
 const {p,d}=await fixture(page);const {snapshot}=await(await page.request.post(`/api/docs/${d}/snapshots`,{data:{name:'private'}})).json();const {project}=await(await page.request.post('/api/projects',{data:{name:'other'}})).json();const {document}=await(await page.request.post(`/api/projects/${project.id}/docs`,{data:{name:'other'}})).json();
 const r=await page.request.post(`/api/docs/${document.id}/restore`,{data:{ref:`s${snapshot.id}`}});expect(r.status()).toBeGreaterThanOrEqual(400);expect(r.status()).toBeLessThan(500);
 expect(await(await page.request.get(`/api/docs/${document.id}/script`)).text()).not.toContain('PRIVATE_QA13C');
});
