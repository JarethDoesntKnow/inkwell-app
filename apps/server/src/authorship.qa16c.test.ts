import {test,expect} from 'vitest';
import * as Y from 'yjs';
import {DocValidator,validateDocument} from './docValidators.js';
import {jsonText} from './safeJson.js';
for(const kind of ['chat','comments'] as const)test(`QA16c ${kind} delete and replay binds new entry to sending user`,()=>{
 const d=new Y.Doc(); const guard=new DocValidator(d,kind);
 const original={id:'same',text:'Please approve this',ts:123,mentions:[],author:'owner',authorName:'Owner'};
 if(kind==='chat')d.getArray('messages').push([original]);else d.getMap('threads').set('t',{id:'t',author:'owner',messages:[original]});
 guard.run({id:'owner',name:'Owner'});
 if(kind==='chat')d.getArray('messages').delete(0,1);else d.getMap('threads').delete('t');
 guard.run({id:'attacker',name:'Other member'});
 if(kind==='chat')d.getArray('messages').push([{...original,author:'attacker',authorName:'Other member'}]);else d.getMap('threads').set('t',{id:'t',author:'attacker',messages:[{...original,author:'attacker',authorName:'Other member'}]});
 guard.run({id:'attacker',name:'Other member'});
 const message:any=kind==='chat'?d.getArray('messages').get(0):(d.getMap('threads').get('t') as any).toJSON().messages[0]; // builder: Y.Map thread
 expect(message.author).toBe('attacker');expect(message.authorName).toBe('Other member');
});
for(const kind of ['script','project','comments','chat','mindmap','notes'] as const)test(`QA16c ${kind} validator idempotence and unknown hostile maps`,()=>{
 const d=new Y.Doc(); const m=d.getMap('hostile');m.set('__proto__','bad');m.set('constructor',new Y.Map());m.set('binary',new Uint8Array([1,2]));m.set('large','x'.repeat(1000000));let v:any='end';for(let i=0;i<150;i++)v={n:v};m.set('deep',v);
 validateDocument(d,kind);const before=Y.encodeStateAsUpdate(d);validateDocument(d,kind);expect(Y.encodeStateAsUpdate(d)).toEqual(before);expect(()=>jsonText(d.getMap('hostile'))).not.toThrow();expect(m.has('__proto__')).toBe(false);
});
