import { test, expect } from 'vitest';
import * as Y from 'yjs';
import { DocValidator } from './docValidators.js';
const alice={id:'alice',name:'Alice'},bob={id:'bob',name:'Bob'},carol={id:'carol',name:'Carol'};
for(const reverseClients of [false,true]) for(const moderator of [false,true]) test(`B62 concurrent offline replies keep both insertions, moderator=${moderator}, reverseClients=${reverseClients}`,()=>{
 const server=new Y.Doc(); server.clientID=1000; const guard=new DocValidator(server,'comments',{mayModerate:u=>moderator&&u.id===carol.id});
 const threads=server.getMap<any>('threads');threads.set('t',{id:'t',messages:[{id:'root',text:'Root',ts:1}]});guard.run(alice);
 const copies=[new Y.Doc(),new Y.Doc()];for(const d of copies)Y.applyUpdate(d,Y.encodeStateAsUpdate(server));
 copies[0].clientID=reverseClients?200:100;copies[1].clientID=reverseClients?100:200;
 const baseline=Y.encodeStateVector(server);
 // builder: threads are Y.Maps; a reply appends to the thread's message array, as the panel does.
 for(const [i,d] of copies.entries()){const t=d.getMap<any>('threads').get('t');t.get('messages').push([{id:`reply${i}`,text:`Offline reply ${i}`,ts:2}]);}
 Y.applyUpdate(server,Y.encodeStateAsUpdate(copies[0],baseline));guard.run(bob);
 Y.applyUpdate(server,Y.encodeStateAsUpdate(copies[1],baseline));guard.run(carol);
 expect(threads.get('t').toJSON().messages.map((m:any)=>m.text).sort()).toEqual(['Offline reply 0','Offline reply 1','Root']);
 for(const d of copies)d.destroy();server.destroy();
});
for(const kind of ['chat','comments'] as const)test(`B62 ${kind} copied entry under new client remains copy author's after validator reload`,()=>{
 const d=new Y.Doc();let g=new DocValidator(d,kind,{mayModerate:()=>false});
 if(kind==='chat')d.getArray('messages').push([{id:'x',text:'Identical',ts:1}]);else d.getMap('threads').set('t',{id:'t',messages:[{id:'x',text:'Identical',ts:1}]});g.run(alice);
 const copied=kind==='chat'?d.getArray<any>('messages').get(0):d.getMap<any>('threads').get('t');
 const copy=new Y.Doc();Y.applyUpdate(copy,Y.encodeStateAsUpdate(d));const sv=Y.encodeStateVector(d);
 // builder: a copied thread is written as its JSON.
 if(kind==='chat')copy.getArray('messages').push([{...copied}]);else copy.getMap('threads').set('copy',copied.toJSON());
 Y.applyUpdate(d,Y.encodeStateAsUpdate(copy,sv));g.run(bob);
 const reloaded=new Y.Doc();Y.applyUpdate(reloaded,Y.encodeStateAsUpdate(d));g=new DocValidator(reloaded,kind,{mayModerate:()=>false});
 if(kind==='chat')expect(reloaded.getArray<any>('messages').toArray().map(m=>m.author)).toEqual(['alice','bob']);else expect(reloaded.getMap<any>('threads').get('copy').toJSON().messages[0].author).toBe('bob');
 d.destroy();copy.destroy();reloaded.destroy();
});
