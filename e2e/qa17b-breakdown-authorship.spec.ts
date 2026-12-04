import {test,expect,type Page} from '@playwright/test';
import {asAdmin,newUserContext} from './helpers';
import * as Y from 'yjs';
import {HocuspocusProvider} from '@hocuspocus/provider';
import WebSocket from 'ws';
async function connect(page:Page,name:string,document=new Y.Doc()){
 const token=(await page.context().cookies()).find(c=>c.name.includes('session'))!.value;
 const provider=new HocuspocusProvider({url:`ws://localhost:${process.env.E2E_PORT}/collab`,name,document,token,WebSocketPolyfill:WebSocket});
 await expect.poll(()=>provider.isSynced).toBe(true);return {doc:document,provider};
}
test('B62 offline concurrent comment replies from two devices both survive reconnect and reload',async({page,browser},info)=>{
 await asAdmin(page);
 const {project}=await page.request.post('/api/projects',{data:{name:'QA17b offline replies'}}).then(r=>r.json());
 const {document}=await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'Replies.fountain',mimeType:'text/plain',buffer:Buffer.from('INT. ROOM - DAY\n\nTesting replies.\n')}}}).then(r=>r.json());
 const email=`qa17b-replies-${Date.now()}@example.com`,member=await newUserContext(browser,'Offline member',email);
 await page.request.post(`/api/projects/${project.id}/members`,{data:{email,role:'editor'}});
 const name=`comments:${document.id}`,owner=await connect(page,name),other=await connect(member.page,name);
 const all=[owner,other];
 try{
 owner.doc.getMap('threads').set('t',{id:'t',quote:'Testing replies.',createdAt:1,messages:[{id:'root',text:'Root message',ts:1}]});
 // builder: threads are Y.Maps (JSON until the server converts them); read them as JSON.
 await expect.poll(()=>(t=>t?.toJSON?t.toJSON():t)(other.doc.getMap<any>('threads').get('t'))?.messages[0]?.author).toBeTruthy();
 await expect.poll(()=>JSON.stringify(owner.doc.getMap('threads').get('t'))).toBe(JSON.stringify(other.doc.getMap('threads').get('t')));
 // Both tabs go offline from an identical server-issued provenance snapshot.
 owner.provider.disconnect();other.provider.disconnect();
 await expect.poll(()=>owner.provider.configuration.websocketProvider.status).toBe('disconnected');await expect.poll(()=>other.provider.configuration.websocketProvider.status).toBe('disconnected');
 // builder: a reply appends to the thread's message array, as the panel does.
 for(const [i,c] of all.entries()){const t=c.doc.getMap<any>('threads').get('t');t.get('messages').push([{id:`offline-${i}`,text:`Offline reply ${i}`,ts:2}]);}
 other.provider.connect();await expect.poll(()=>other.provider.configuration.websocketProvider.status).toBe('connected');await page.waitForTimeout(700);
 owner.provider.connect();await expect.poll(()=>owner.provider.configuration.websocketProvider.status).toBe('connected');await page.waitForTimeout(700);
 const observer=await connect(page,name);all.push(observer);
 await page.goto(`/p/${project.id}/d/${document.id}`);await expect(page.locator('.pm-script:visible')).toBeVisible();
 await page.getByRole('tab',{name:'Comments',exact:true}).click();
 await page.screenshot({path:info.outputPath('offline-comment-replies.png')});
 await page.reload();await expect(page.locator('.pm-script:visible')).toBeVisible();
 expect(observer.doc.getMap<any>('threads').get('t').toJSON().messages.map((m:any)=>m.text).sort()).toEqual(['Offline reply 0','Offline reply 1','Root message']);
 }finally{all.forEach(c=>{c.provider.destroy();c.doc.destroy();});await member.ctx.close();}
});
for(const kind of ['chat','comments'])test(`B62 ${kind} same user new device offline insert and removed author retain identity`,async({page,browser})=>{
 await asAdmin(page);const {project}=await page.request.post('/api/projects',{data:{name:'QA17b devices'}}).then(r=>r.json());
 const {document}=await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'Devices.fountain',mimeType:'text/plain',buffer:Buffer.from('INT. ROOM - DAY\n\nDevices.\n')}}}).then(r=>r.json());
 const email=`qa17b-${kind}-${Date.now()}@example.com`,member=await newUserContext(browser,'Device author',email);
 await page.request.post(`/api/projects/${project.id}/members`,{data:{email,role:'editor'}});
 const {user}=await member.page.request.get('/api/me').then(r=>r.json());
 const name=kind==='chat'?`chat:${project.id}`:`comments:${document.id}`,owner=await connect(page,name),a=await connect(member.page,name),b=await connect(member.page,name);const all=[owner,a,b];
 const read=(d:Y.Doc):any[]=>kind==='chat'?d.getArray('messages').toArray():[...d.getMap<any>('threads').values()].flatMap(t=>(t?.toJSON?t.toJSON():t).messages); // builder: Y.Map threads
 const insert=(d:Y.Doc,id:string)=>{const m={id,text:'Same words',ts:1,author:'FORGED',authorName:'FORGED'};if(kind==='chat')d.getArray('messages').push([m]);else d.getMap('threads').set(id,{id,messages:[m]});};
 try{
 insert(a.doc,'device-a');await expect.poll(()=>read(owner.doc).length).toBe(1);
 b.provider.disconnect();await expect.poll(()=>b.provider.configuration.websocketProvider.status).toBe('disconnected');insert(b.doc,'offline-b');b.provider.connect();await expect.poll(()=>read(owner.doc).length).toBe(2);
 expect(read(owner.doc).map(m=>m.author)).toEqual([user.id,user.id]);
 await page.request.delete(`/api/projects/${project.id}/members/${user.id}`);await page.waitForTimeout(500);
 const fresh=await connect(page,name);all.push(fresh);expect(read(fresh.doc).map(m=>m.author)).toEqual([user.id,user.id]);
 }finally{all.forEach(c=>{c.provider.destroy();c.doc.destroy();});await member.ctx.close();}
});
