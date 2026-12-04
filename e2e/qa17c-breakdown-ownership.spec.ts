import { test, expect } from '@playwright/test';
import { asAdmin, newUserContext } from './helpers';
import * as Y from 'yjs';
import { HocuspocusProvider } from '@hocuspocus/provider';
import WebSocket from 'ws';
async function connect(page:any, name:string) {
 const token=(await page.context().cookies()).find((c:any)=>c.name.includes('session'))!.value;
 const doc=new Y.Doc();
 const provider=new HocuspocusProvider({url:`ws://localhost:${process.env.E2E_PORT}/collab`,name,document:doc,token,WebSocketPolyfill:WebSocket});
 await expect.poll(()=>provider.isSynced).toBe(true);return {doc,provider};
}
for(const kind of ['script','project','notes','mindmap','chat','comments']) test(`QA17c ${kind} persisted client ownership rejects takeover after reconnect`,async({page,browser,playwright,baseURL},info)=>{
 await asAdmin(page);
 const {project}=await page.request.post('/api/projects',{data:{name:'QA17c ownership'}}).then(r=>r.json());
 const {document}=await page.request.post(`/api/projects/${project.id}/docs`,{data:{name:'Ownership target',kind:['notes','mindmap'].includes(kind)?kind:'script'}}).then(r=>r.json());
 const email=`qa17c-${kind}-${Date.now()}@example.com`;
 const member=await newUserContext(browser,'Other writer',email);
 await page.request.post(`/api/projects/${project.id}/members`,{data:{email,role:kind==='chat'?'viewer':kind==='comments'?'commenter':'editor'}});
 const name=kind==='project'||kind==='chat'?`${kind}:${project.id}`:kind==='comments'?`comments:${document.id}`:`doc:${document.id}`;
 const owner=await connect(page,name);const id=owner.doc.clientID;
 owner.doc.getMap('qa17c').set('original','kept');
 const observer=await connect(page,name);
 await expect.poll(()=>observer.doc.getMap('qa17c').get('original')).toBe('kept');
 owner.provider.destroy();owner.doc.destroy();observer.provider.destroy();observer.doc.destroy();
 // Wait beyond the collaboration store/unload debounce before reconnecting.
 await page.waitForTimeout(4000);
 const other=await connect(member.page,name); const fresh=await connect(page,name);
 try {
  other.doc.clientID=id;other.doc.getMap('qa17c').set('forged','TAKEOVER');
  await page.waitForTimeout(750);
  expect(fresh.doc.getMap('qa17c').get('forged')).toBeUndefined();
  expect(fresh.doc.getMap('qa17c').get('original')).toBe('kept');
  // builder: use a fresh HTTP pool for the backup POST after the reconnect waits.
  const backupRequest=await playwright.request.newContext({baseURL,storageState:await page.context().storageState()});
  try {
   expect((await backupRequest.post('/api/admin/backups')).status()).toBe(200);
  } finally {await backupRequest.dispose();}
  await page.goto(`/p/${project.id}/d/${document.id}`);
  await expect(page.getByRole('navigation',{name:'Ribbon'})).toBeVisible();
  await page.screenshot({path:info.outputPath(`${kind}-after-takeover.png`)});
 } finally {other.provider.destroy();fresh.provider.destroy();await member.ctx.close();}
});

test('QA17c create move and import reject parents outside a live same-project folder',async({page})=>{
 await asAdmin(page);
 const makeProject=async()=> (await page.request.post('/api/projects',{data:{name:'QA17c parents'}}).then(r=>r.json())).project.id;
 const p=await makeProject(), other=await makeProject();
 const make=async(pid:string,kind:string)=>(await page.request.post(`/api/projects/${pid}/docs`,{data:{name:`QA17c ${kind}`,kind}}).then(r=>r.json())).document.id;
 const moving=await make(p,'script'), folder=await make(p,'folder'), dead=await make(p,'folder');
 await page.request.delete(`/api/docs/${dead}`);
 for(const parentId of [moving,dead,await make(other,'folder'),'__proto__','missing']) {
  const create=await page.request.post(`/api/projects/${p}/docs`,{data:{name:'Rejected',parentId}});
  const move=await page.request.patch(`/api/docs/${moving}`,{data:{parentId}});
  const upload=await page.request.post(`/api/projects/${p}/import`,{multipart:{parentId,file:{name:'parent-probe.fountain',mimeType:'text/plain',buffer:Buffer.from('INT. ROOM - DAY\n\nWords.')}}});
  for(const r of [create,move,upload])expect(r.status()).toBe(400);
  expect(await upload.text()).toContain('parent-probe.fountain');
 }
 expect((await page.request.patch(`/api/docs/${moving}`,{data:{parentId:folder}})).status()).toBe(200);
});
