import {test,expect} from 'vitest';
import * as Y from 'yjs';
import fc from 'fast-check';
import {validateDocument} from './docValidators.js';
import './bootstrap/modules.js';
import {jsonText} from './safeJson.js';
import {safeNoteText} from '../../../packages/shared/src/modules/breakdown/breakdownStore.js';
for(const kind of ['chat','comments'] as const)test(`QA15c ${kind} validates every display field after wire reload`,()=>{
 fc.assert(fc.property(fc.constantFrom('authorName','quote'),fc.constantFrom({},[],{toString:null}), (field,value)=>{
  const doc=new Y.Doc();const msg={id:'m',author:'a',text:'legitimate text',ts:1,mentions:[],...(field==='authorName'?{authorName:value}:{})};
  if(kind==='chat')doc.getArray('messages').push([msg]);else doc.getMap('threads').set('t',{id:'t',messages:[msg],...(field==='quote'?{quote:value}:{})});
  const fresh=new Y.Doc();Y.applyUpdate(fresh,Y.encodeStateAsUpdate(doc));validateDocument(fresh,kind);
  const records=kind==='chat'?fresh.getArray('messages').toArray():[...fresh.getMap('threads').values()];
  for(const record of records as any[]){
   const messages=kind==='chat'?[record]:record.messages;
   if(kind==='comments')expect(record.quote===undefined||typeof record.quote==='string').toBe(true);
   for(const m of messages){expect(m.authorName===undefined||typeof m.authorName==='string').toBe(true);expect(m.text).toBe('legitimate text');}
  }
  expect(()=>jsonText(fresh.getMap('extra'))).not.toThrow();doc.destroy();fresh.destroy();
 }),{numRuns:Number(process.env.FUZZ_RUNS||100)});
});
test('QA15c project sheet text reader ignores embeds and preserves legitimate text',()=>{
 const doc=new Y.Doc();doc.getText('bdnote:doc|scene').insert(0,'Keep');doc.getText('bdnote:doc|scene').insertEmbed(0,{bad:'object'});validateDocument(doc,'project');
 expect(safeNoteText(doc,'doc','scene')?.toString()).toBe('Keep');
});
