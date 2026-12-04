import {test,expect} from '@playwright/test';
import {asAdmin} from './helpers';
import * as Y from 'yjs';
import {HocuspocusProvider} from '@hocuspocus/provider';
import WebSocket from 'ws';
async function fixture(page:any){await asAdmin(page);const {project}=await(await page.request.post('/api/projects',{data:{name:'QA12c security'}})).json();const r=await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'private.fountain',mimeType:'text/plain',buffer:Buffer.from('INT. ROOM - DAY\n\nPRIVATE_QA12C\n')}}});expect(r.ok()).toBe(true);return {p:project.id,d:(await r.json()).document.id};}
test('QA12c Origin exact host scheme port and malformed origins',async({page})=>{
 const {p,d}=await fixture(page);const port=process.env.E2E_PORT;for(const origin of [`https://localhost:${port}`,`http://localhost:${Number(port)+1}`,`http://127.0.0.1:${port}`,'null','https://evil.example',`http://localhost:${port}.evil.example`]){const r=await page.request.post(`/api/projects/${p}/share-links`,{headers:{origin},data:{kind:'breakdown',docId:d}});expect(r.status(),origin).toBe(403);}
 expect((await page.request.post(`/api/projects/${p}/share-links`,{headers:{origin:`http://localhost:${port}`},data:{kind:'breakdown',docId:d}})).status()).toBe(200);
});
test('QA12c hostile nested XML socket update must not crash or bypass lock repair',async({page},info)=>{
 const {p,d}=await fixture(page);await page.goto(`/p/${p}/d/${d}`);await expect(page.locator('.pm-script:visible')).toBeVisible();await page.screenshot({path:info.outputPath('before-hostile-lock.png'),fullPage:true});
 const token=(await page.context().cookies()).find(c=>c.name.includes('session'))!.value;const y=new Y.Doc();const provider=new HocuspocusProvider({url:`ws://localhost:${process.env.E2E_PORT}/collab`,name:`doc:${d}`,document:y,token,WebSocketPolyfill:WebSocket});
 try{await expect.poll(()=>provider.isSynced).toBe(true);const line=y.getXmlFragment('prosemirror').get(0) as Y.XmlElement;line.setAttribute('lockedBy','another-user');await expect.poll(async()=>JSON.stringify((await(await page.request.get(`/api/docs/${d}/script`)).json()).script)).toContain('another-user');
 const child=new Y.XmlElement('span');child.setAttribute('bad',{toString:null} as any);line.insert(0,[child]);await page.waitForTimeout(700);
 expect((await page.request.get('/api/health')).ok()).toBe(true);const response=await page.request.get(`/api/docs/${d}/script`);expect(response.status()).toBe(200);expect(await response.text()).not.toContain('span');
 }finally{provider.destroy();y.destroy();}
});
if(process.env.PUBLIC_URL) test('QA12c configured PUBLIC_URL alone defines allowed API origin',async({request})=>{
 const origin=new URL(process.env.PUBLIC_URL!).origin;
 // Authorization can fail, but the origin middleware must accept only the configured origin.
 const allowed=await request.post('/api/projects',{headers:{origin},data:{name:'proxy'}});expect(allowed.status()).toBe(401);
 for(const foreign of [`http://localhost:${process.env.E2E_PORT}`,origin.replace('https:','http:'),origin.replace(':9443',':9444')]){
 const response=await request.post('/api/projects',{headers:{origin:foreign},data:{name:'proxy'}});expect(response.status(),foreign).toBe(403);
 }
});
test('QA12c hostile identity maps on live socket keep public sheets and exports usable',async({page},info)=>{
 const {p,d}=await fixture(page);await page.goto(`/p/${p}/d/${d}`);await expect(page.locator('.pm-script:visible')).toBeVisible();
 const token=(await page.context().cookies()).find(c=>c.name.includes('session'))!.value;const y=new Y.Doc();const provider=new HocuspocusProvider({url:`ws://localhost:${process.env.E2E_PORT}/collab`,name:`project:${p}`,document:y,token,WebSocketPolyfill:WebSocket});
 try{await expect.poll(()=>provider.isSynced).toBe(true);const scene=(await(await page.request.get(`/api/docs/${d}/script`)).json()).script.blocks[0].id;
 y.transact(()=>{y.getMap('elements').set('props:original',{name:'Original',category:'props'});y.getMap('breakdown').set(`${d}|${scene}|i|props:original`,{name:'Original',category:'props',elementId:'props:original'});
 for(const map of ['elementAllocations','elementOrigins','elementFormerNames','removedSceneOrigins'])for(const [i,value] of [null,false,[],{toString:null},{id:{bad:true},key:'props:original',t:1e300},new Y.Map(),new Y.Text('hostile')].entries())y.getMap(map).set(i===0?'props:original':`bad${i}`,value);
 });
 await expect.poll(async()=>await(await page.request.get(`/api/docs/${d}/breakdown/sheets.html`)).text()).toContain('Original');
 for(const format of ['json','fdx','fountain','html','rtf','txt','csv','docx'])expect((await page.request.get(`/api/docs/${d}/export/${format}`)).status(),format).toBe(200);
 const {link}=await(await page.request.post(`/api/projects/${p}/share-links`,{data:{kind:'breakdown',docId:d}})).json();const publicBody=await(await page.request.get(`/api/public/share/${link.token}`)).text();expect(publicBody).not.toContain('PRIVATE_QA12C');await page.goto(`/share/${link.token}`);await expect(page.getByRole('article')).toContainText('Original');await page.screenshot({path:info.outputPath('hostile-new-identity-maps.png'),fullPage:true});
 }finally{provider.destroy();y.destroy();}
});
