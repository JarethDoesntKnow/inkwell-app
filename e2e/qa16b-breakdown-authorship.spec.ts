import { test, expect, type Page } from '@playwright/test';
import { asAdmin, newUserContext } from './helpers';
import * as Y from 'yjs';
import { HocuspocusProvider } from '@hocuspocus/provider';
import WebSocket from 'ws';
async function connect(page: Page, name: string) {
 const token = (await page.context().cookies()).find(c => c.name.includes('session'))!.value;
 const doc = new Y.Doc();
 const provider = new HocuspocusProvider({url:`ws://localhost:${process.env.E2E_PORT}/collab`,name,document:doc,token,WebSocketPolyfill:WebSocket});
 await expect.poll(() => provider.isSynced).toBe(true);
 return {doc, provider};
}
for (const kind of ['chat', 'comments']) for (const scenario of ['replay', 'duplicate deletion']) test(`B60 ${kind} ${scenario} cannot impersonate the original sender`, async ({page,browser},info) => {
 await asAdmin(page);
 const {project} = await (await page.request.post('/api/projects',{data:{name:'QA16b authorship'}})).json();
 const {document} = await (await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'Auth.fountain',mimeType:'text/plain',buffer:Buffer.from('INT. ROOM - DAY\n\nTesting authorship.\n')}}})).json();
 const email=`qa16b-${kind}-${Date.now()}@example.com`;
 const member=await newUserContext(browser,'Replay sender',email);
 await page.request.post(`/api/projects/${project.id}/members`,{data:{email,role:'editor'}});
 const {user:actual}=await (await member.page.request.get('/api/me')).json();
 const name=kind==='chat'?`chat:${project.id}`:`comments:${document.id}`;
 const owner=await connect(page,name), attacker=await connect(member.page,name);
 const read=(d:Y.Doc):any[]=>kind==='chat'?d.getArray('messages').toArray():(t=>t?.toJSON?t.toJSON():t)(d.getMap<any>('threads').get('t'))?.messages||[]; // builder: Y.Map threads (JSON until the server converts it)
 // builder: preserve surviving chat items; replacing them creates new insertions.
 const write=(d:Y.Doc,messages:any[])=>kind==='chat'?d.transact(()=>{const a=d.getArray('messages');for(let i=a.length-1;i>=0;i--)if(!messages.includes(a.get(i)))a.delete(i,1);const old=a.toArray();a.push(messages.filter(m=>!old.includes(m)));}):d.getMap('threads').set('t',{...(t=>t?.toJSON?t.toJSON():t)(d.getMap<any>('threads').get('t')),id:'t',quote:'Testing',createdAt:1,messages});
 try {
 write(owner.doc,[{id:'approval',text:'APPROVED_QA16B',ts:1,mentions:[]}]);
 await expect.poll(()=>read(attacker.doc).length).toBe(1);
 await expect.poll(()=>read(attacker.doc)[0]?.author).toBeTruthy();
 const saved={...read(attacker.doc)[0]};
 if(scenario==='replay') {
 // builder: the owner authorizes deletion; the replay still comes from the attacker.
 write(owner.doc,[]);await expect.poll(()=>read(attacker.doc).length).toBe(0);
 write(attacker.doc,[saved]);await expect.poll(()=>read(owner.doc).length).toBe(1);
 } else {
 write(attacker.doc,[read(attacker.doc)[0],saved]);await expect.poll(()=>read(owner.doc).length).toBe(2);
 await expect.poll(()=>read(owner.doc)[1]?.author).toBe(actual.id);
 // builder: only the owner can delete the first author's entry.
 write(owner.doc,[read(owner.doc)[1]]);await expect.poll(()=>read(owner.doc).length).toBe(1);
 }
 await page.waitForTimeout(500);
 await page.goto(`/p/${project.id}/d/${document.id}`);
 await expect(page.locator('.pm-script:visible')).toBeVisible();
 await page.getByRole('tab',{name:kind==='chat'?'Chat':'Comments',exact:true}).click();
 await expect(page.getByText('APPROVED_QA16B',{exact:true})).toBeVisible();
 await page.screenshot({path:info.outputPath(`${kind}-replayed-author.png`)});
 expect(read(owner.doc)[0].author).toBe(actual.id);
 } finally {owner.provider.destroy();attacker.provider.destroy();owner.doc.destroy();attacker.doc.destroy();await member.ctx.close();}
});

test('B62 another connection cannot append structs under an owned Yjs client ID', async ({page,browser}) => {
 await asAdmin(page);
 const {project}=await page.request.post('/api/projects',{data:{name:'Owned Yjs client'}}).then(r=>r.json());
 const email=`qa16b-client-${Date.now()}@example.com`;
 const other=await newUserContext(browser,'Other writer',email);
 await page.request.post(`/api/projects/${project.id}/members`,{data:{email,role:'editor'}});
 const owner=await connect(page,`chat:${project.id}`), attacker=await connect(other.page,`chat:${project.id}`);
 try {
  const ownedClient=owner.doc.clientID;
  owner.doc.getArray('messages').push([{id:'original',text:'Original',ts:1}]);
  await expect.poll(()=>attacker.doc.getArray('messages').length).toBe(1);
  attacker.doc.clientID=ownedClient;
  attacker.doc.getArray('messages').push([{id:'forged-client',text:'Forged client',ts:2}]);
  await page.waitForTimeout(750);
  expect(owner.doc.getArray<any>('messages').toArray().map(m=>m.text)).toEqual(['Original']);
 } finally {owner.provider.destroy();attacker.provider.destroy();await other.ctx.close();}
});
