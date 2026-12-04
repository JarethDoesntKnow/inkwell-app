import { test, expect } from '@playwright/test';
import { asAdmin } from './helpers';
import * as Y from 'yjs';
import { HocuspocusProvider } from '@hocuspocus/provider';
import WebSocket from 'ws';
test('B19 B56 server refuses attribute edits bundled with orphan unlock',async({page})=>{
 await asAdmin(page);
 const {project}=await(await page.request.post('/api/projects',{data:{name:'QA15b orphan attributes'}})).json();
 const payload={format:'inkwell-screenplay',version:1,document:{meta:{template:'feature'},blocks:[{kind:'line',id:'orphan',type:'action',lockedBy:'departed',runs:[{text:'Protected words'}]}]}};
 const {document}=await(await page.request.post(`/api/projects/${project.id}/import`,{multipart:{file:{name:'lock.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(payload))}}})).json();
 const doc=new Y.Doc();const provider=new HocuspocusProvider({url:`ws://localhost:${process.env.E2E_PORT}/collab`,name:`doc:${document.id}`,document:doc,token:(await page.context().cookies()).find(c=>c.name.includes('session'))!.value,WebSocketPolyfill:WebSocket});
 try{
 await expect.poll(()=>provider.isSynced).toBe(true);
 doc.transact(()=>{const line=doc.getXmlFragment('prosemirror').get(0) as Y.XmlElement;line.removeAttribute('lockedBy');line.setAttribute('type','character');line.setAttribute('omitted',true as unknown as string);});
 await page.waitForTimeout(700);
 const {script}=await(await page.request.get(`/api/docs/${document.id}/script`)).json();
 expect.soft(script.blocks[0].type).toBe('action');expect(script.blocks[0].omitted).not.toBe(true);
 }finally{provider.destroy();doc.destroy();}
});
