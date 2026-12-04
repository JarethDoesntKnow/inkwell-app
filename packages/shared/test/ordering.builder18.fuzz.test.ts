import {test,expect} from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import { createElement, patchElement, resolveElement, ELEMENT_FIELDS_MAP } from '@inkwell/shared/modules/breakdown';
import {DocValidator} from '../../../apps/server/src/docValidators.js';

test('causal and concurrent field writes converge across delivery and validation orders',()=>{
 fc.assert(fc.property(fc.integer({min:2,max:4}),fc.array(fc.record({copy:fc.nat(),peer:fc.nat(),sync:fc.boolean(),width:fc.integer({min:0,max:20000})}),{minLength:2,maxLength:25}),fc.func(fc.integer()),(count,ops,order)=>{
  const seed=new Y.Doc(),id=createElement(seed,'props','Lamp');
  const copies=Array.from({length:count},()=>{const d=new Y.Doc();Y.applyUpdate(d,Y.encodeStateAsUpdate(seed));return d;});
  const updates:Uint8Array[]=[];
  ops.forEach((op,i)=>{
   const d=copies[op.copy%count];
   if(op.sync)Y.applyUpdate(d,Y.encodeStateAsUpdate(copies[op.peer%count]));
   if(op.width){d.getMap(ELEMENT_FIELDS_MAP).set(`${id}|source|${100000+i}`,{v:`hostile${i}`,t:'9'.repeat(op.width)});}
   const before=resolveElement(d,id)?.source;
   patchElement(d,id,{name:'Lamp',category:'props'},{source:`write${i}`});
   expect(resolveElement(d,id)?.source).toBe(`write${i}`);
   expect(resolveElement(d,id)?.source).not.toBe(before);
   updates.push(Y.encodeStateAsUpdate(d));
  });
  const results:string[]=[];
  for(const delivery of [updates,[...updates].reverse(),updates.map((u,i)=>({u,n:order(i)})).sort((a,b)=>a.n-b.n).map(x=>x.u)]){
   const server=new Y.Doc();Y.applyUpdate(server,Y.encodeStateAsUpdate(seed));const validator=new DocValidator(server,'project');
   delivery.forEach((u,i)=>{Y.applyUpdate(server,u);if(order(i+100)%2)validator.run();});validator.run();
   results.push(resolveElement(server,id)?.source||'');
   for(const d of copies)Y.applyUpdate(d,Y.encodeStateAsUpdate(server));
   for(const d of copies)expect(resolveElement(d,id)?.source).toBe(results[0]);
   server.destroy();
  }
  expect(new Set(results).size).toBe(1);
  for(const d of [seed,...copies])d.destroy();
 }),{numRuns:Number(process.env.FUZZ_RUNS||100)});
});

test('successors of a twenty-digit maximum never reuse a causal identity',()=>{
 const d=new Y.Doc(),id=createElement(d,'props','Lamp');
 d.getMap(ELEMENT_FIELDS_MAP).set(`${id}|source|999`,{v:'maximum',t:'9'.repeat(20)});
 for(let i=0;i<10;i++){
  patchElement(d,id,{name:'Lamp',category:'props'},{source:`successor${i}`});
  expect(resolveElement(d,id)?.source).toBe(`successor${i}`);
 }
 d.destroy();
});

test('an observed loser cannot revive after a successor of a maximum counter',()=>{
 const d=new Y.Doc(),id=createElement(d,'props','Lamp');
 patchElement(d,id,{name:'Lamp',category:'props'},{source:'first'});
 d.getMap(ELEMENT_FIELDS_MAP).set(`${id}|source|998`,{v:'loser',t:'9'});
 patchElement(d,id,{name:'Lamp',category:'props'},{source:'second'});
 d.getMap(ELEMENT_FIELDS_MAP).set(`${id}|source|999`,{v:'maximum',t:'9'.repeat(20)});
 for(let i=0;i<5;i++){
  patchElement(d,id,{name:'Lamp',category:'props'},{source:`successor${i}`});
  expect(resolveElement(d,id)?.source).toBe(`successor${i}`);
 }
 d.destroy();
});
