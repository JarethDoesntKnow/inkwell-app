import {test,expect} from '@playwright/test';
import {asAdmin,newUserContext} from './helpers';
import * as Y from 'yjs';
import {HocuspocusProvider} from '@hocuspocus/provider';
import WebSocket from 'ws';
import http from 'node:http';
async function fixture(page:any){
 await asAdmin(page);
 const {project}=await(await page.request.post('/api/projects',{data:{name:'QA16c private'}})).json();
 const r=await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'private.fountain',mimeType:'text/plain',buffer:Buffer.from('INT. PRIVATE - DAY\n\nSECRETQA15CACTION\n')}}});
 expect(r.ok()).toBe(true);return {p:project.id,d:(await r.json()).document.id};
}
async function connect(page:any,name:string){
 const token=(await page.context().cookies()).find((c:any)=>c.name.includes('session'))!.value;
 const y=new Y.Doc();const provider=new HocuspocusProvider({url:`ws://localhost:${process.env.E2E_PORT}/collab`,name,document:y,token,WebSocketPolyfill:WebSocket});
 await expect.poll(()=>provider.isSynced).toBe(true);return {y,provider};
}

for(const kind of ['chat','comments'])test(`QA16c ${kind} member replay cannot acquire another author's identity`,async({page,browser},info)=>{
 const {p,d}=await fixture(page);const other=await newUserContext(browser,'Replay member',`qa16c-${kind}-${Date.now()}@example.com`);
 await page.request.post(`/api/projects/${p}/members`,{data:{email:(await other.page.request.get('/api/me').then(r=>r.json())).user.email,role:kind==='chat'?'viewer':'commenter'}});
 const name=kind==='chat'?`chat:${p}`:`comments:${d}`;const owner=await connect(page,name);const member=await connect(other.page,name);
 try{
 const m={id:'original',text:'REPLAY QA16C',ts:123,mentions:[],author:'forged',authorName:'forged'};
 if(kind==='chat')owner.y.getArray('messages').push([m]);else owner.y.getMap('threads').set('original',{id:'original',messages:[m]});
 await expect.poll(()=>JSON.stringify(kind==='chat'?member.y.getArray('messages').toArray():member.y.getMap('threads').toJSON())).toContain('REPLAY QA16C');await page.waitForTimeout(400);
 // builder: threads are Y.Maps; a replayed thread is written as its JSON.
 const saved:any=kind==='chat'?member.y.getArray('messages').get(0):(t=>t?.toJSON?t.toJSON():t)(member.y.getMap('threads').get('original') as any);
 if(kind==='chat')member.y.getArray('messages').delete(0,1);else member.y.getMap('threads').delete('original');
 await page.waitForTimeout(400);
 // builder: unauthorized deletion is repaired. The author then deletes before the member replays.
 if(kind==='chat') {
   await expect.poll(()=>owner.y.getArray('messages').length).toBe(1);
   owner.y.getArray('messages').delete(0,1);
   await expect.poll(()=>member.y.getArray('messages').length).toBe(0);
 } else {
   await expect.poll(()=>owner.y.getMap('threads').has('original')).toBe(true);
   owner.y.getMap('threads').delete('original');
   await expect.poll(()=>member.y.getMap('threads').has('original')).toBe(false);
 }
 if(kind==='chat')member.y.getArray('messages').push([saved]);else member.y.getMap('threads').set('original',saved);
 await page.waitForTimeout(600);
 await page.goto(`/p/${p}/d/${d}`);await expect(page.locator('.pm-script:visible')).toBeVisible();await page.getByRole('tab',{name:kind==='chat'?'Chat':'Comments',exact:true}).click();
 await page.screenshot({path:info.outputPath(`${kind}-replayed.png`)});
 const record:any=kind==='chat'?owner.y.getArray('messages').get(0):(t=>t?.toJSON?t.toJSON():t)(owner.y.getMap('threads').get('original') as any).messages[0];
 const user=(await other.page.request.get('/api/me').then(r=>r.json())).user;
 expect(record.author).toBe(user.id);expect(record.authorName).toBe(user.name);
 }finally{owner.provider.destroy();member.provider.destroy();await other.ctx.close();}
});
test('QA16c real foreign page cannot change HTTP state',async({page,context})=>{
 const {p}=await fixture(page);const server=http.createServer((_q,r)=>r.end('<!doctype html><title>foreign</title>'));
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 try{
 const port=(server.address() as any).port;const foreign=await context.newPage();await foreign.goto(`http://localhost:${port}`);
 await foreign.evaluate(async(base)=>{await fetch(base+'/api/projects',{method:'POST',credentials:'include',headers:{'Content-Type':'text/plain'},body:JSON.stringify({name:'FOREIGN_QA16C'})}).catch(()=>{});},`http://localhost:${process.env.E2E_PORT}`);
 expect(await page.request.get('/api/projects').then(r=>r.text())).not.toContain('FOREIGN_QA16C');
 }finally{await new Promise<void>(r=>server.close(()=>r()));}
});
test('QA16c auth group and project route malformed-body extension',async({page})=>{
 const {p,d}=await fixture(page);const {group}=await page.request.post('/api/groups',{data:{name:'QA16c'}}).then(r=>r.json());
 const user=(await page.request.get('/api/me').then(r=>r.json())).user;
 const routes=[['PATCH','/api/me'],['PATCH','/api/admin/settings'],['PATCH',`/api/admin/users/${user.id}`],['PATCH',`/api/groups/${group.id}`],['POST',`/api/groups/${group.id}/members`],['PATCH',`/api/projects/${p}`]];
 const failures:string[]=[];
 for(const [method,url] of routes)for(const body of ['null','[]','123','{bad',JSON.stringify({name:{toString:1},prefs:[],role:{},userId:[],groupId:{},enabled:[],integrations:[]})]){
 const r=await page.request.fetch(url,{method,data:body,headers:{'content-type':'application/json'}});if(r.status()<400||r.status()>=500)failures.push(`${method} ${url} ${body} -> ${r.status()}`);
 }
 expect(failures).toEqual([]);
});
test('QA16c notes embeds heal through wire reload and keep text export and backups',async({page,browser},info)=>{
 const {p}=await fixture(page);const {document:d}=await page.request.post(`/api/projects/${p}/docs`,{data:{kind:'notes',name:'QA16c notes'}}).then(r=>r.json());
 const email=`qa16c-notes-${Date.now()}@example.com`;const other=await newUserContext(browser,'Notes editor',email);await page.request.post(`/api/projects/${p}/members`,{data:{email,role:'editor'}});
 const c=await connect(other.page,`doc:${d.id}`);
 try{c.y.getText('md').insert(0,'Keep QA16c notes <img src=x onerror=alert(1)>');c.y.getText('md').insertEmbed(4,new Y.Map());c.y.getMap('extra').set('__proto__','bad');await page.waitForTimeout(500);
 await page.goto(`/p/${p}/d/${d.id}`);await page.reload();await expect(page.getByRole('navigation',{name:'Ribbon'})).toBeVisible();await page.waitForTimeout(600);await page.screenshot({path:info.outputPath('notes-hostile.png')});
 const fresh=await connect(page,`doc:${d.id}`);expect(fresh.y.getText('md').toString()).toContain('Keep QA16c notes');expect(fresh.y.getText('md').toDelta().every((r:any)=>typeof r.insert==='string')).toBe(true);fresh.provider.destroy();
 expect((await page.request.post('/api/admin/backups')).status()).toBe(200);
 }finally{c.provider.destroy();await other.ctx.close();}
});
test('QA16c share expiry project deletion and unknown links answer identically',async({page,browser})=>{
 const {p,d}=await fixture(page);const {link}=await page.request.post(`/api/projects/${p}/share-links`,{data:{kind:'breakdown',docId:d,expiresDays:0.000001}}).then(r=>r.json());
 const anon=await browser.newContext();try{const ap=await anon.newPage();await page.waitForTimeout(150);const unknown=await ap.request.get('/api/public/share/'+'z'.repeat(32));const expired=await ap.request.get(`/api/public/share/${link.token}`);expect(expired.status()).toBe(404);expect(await expired.text()).toBe(await unknown.text());
 const live=await page.request.post(`/api/projects/${p}/share-links`,{data:{kind:'breakdown',docId:d}}).then(r=>r.json());await page.request.delete(`/api/projects/${p}`);const deleted=await ap.request.get(`/api/public/share/${live.link.token}`);expect(deleted.status()).toBe(404);expect(await deleted.text()).toBe(await unknown.text());
 }finally{await anon.close();}
});
