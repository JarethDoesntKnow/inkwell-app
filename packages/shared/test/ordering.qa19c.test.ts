import {test,expect} from 'vitest';
import * as Y from 'yjs';
import { createElement, resolveElement, patchElement } from '@inkwell/shared/modules/breakdown';
import {DocValidator} from '../../../apps/server/src/docValidators';

for(const mode of ['self','cycle','ancestors'] as const)test(`QA19c hostile ${mode} causal pointers cannot erase an honest field`,()=>{
 const d=new Y.Doc();const id=createElement(d,'props','Lamp');
 const fields=d.getMap<any>('elementFields');
 const a=`${id}|notes|1`, b=`${id}|notes|2`;
 fields.set(a,{v:'HONEST_NOTE',t:'10'});
 const guard=new DocValidator(d,'project');guard.run();
 expect(resolveElement(d,id)?.notes).toBe('HONEST_NOTE');
 if(mode==='self')fields.set(a,{v:'HONEST_NOTE',t:'10',sup:{w:a,t:'10'}});
 if(mode==='cycle'){
  fields.set(a,{v:'HONEST_NOTE',t:'10',sup:{w:b,t:'11'}});
  fields.set(b,{v:'hostile',t:'11',sup:{w:a,t:'10'}});
 }
 if(mode==='ancestors')fields.set(b,{v:'hostile',t:'11',sup:{w:a,t:'10'},ancestors:[{w:b,t:'11'}]});
 guard.run();
 const fresh=new Y.Doc();Y.applyUpdate(fresh,Y.encodeStateAsUpdate(d));new DocValidator(fresh,'project').run();
 expect(resolveElement(fresh,id)?.notes).toBeTruthy();
 d.destroy();fresh.destroy();
});

test('QA19c cross-field pointers and a long causal chain stay bounded and preserve honest neighbors',()=>{
 const d=new Y.Doc();const id=createElement(d,'props','Lamp');patchElement(d,id,{name:'Lamp',category:'props'},{source:'HONEST_SOURCE'});
 const fields=d.getMap<any>('elementFields');
 for(let i=0;i<3000;i++)fields.set(`${id}|notes|${i}`,{v:`note ${i}`,t:String(i),sup:{w:`${id}|notes|${i-1}`,t:String(i-1)}});
 fields.set(`${id}|status|1`,{v:'status',t:'1',sup:{w:`${id}|notes|2999`,t:'2999'}});
 new DocValidator(d,'project').run();
 const start=performance.now(),r=resolveElement(d,id);
 expect(r?.source).toBe('HONEST_SOURCE');expect(r?.notes).toBe('note 2999');expect(performance.now()-start).toBeLessThan(2000);
 d.destroy();
});

// An acyclic observed successor is allowed to replace its predecessor. A malformed
// cycle must not leave a populated field with no readable value after reload.
test('QA19c generated causal cycles retain a readable field after validation and wire reload',async()=>{
 const fc=await import('fast-check');
 fc.assert(fc.property(fc.integer({min:1,max:30}),n=>{
  const d=new Y.Doc(),id=createElement(d,'props','Cycle');
  for(let i=0;i<n;i++)d.getMap('elementFields').set(`${id}|notes|${i}`,{v:`value ${i}`,t:String(i),sup:{w:`${id}|notes|${(i+1)%n}`,t:String((i+1)%n)}});
  new DocValidator(d,'project').run();
  const fresh=new Y.Doc();Y.applyUpdate(fresh,Y.encodeStateAsUpdate(d));new DocValidator(fresh,'project').run();
  try{expect(resolveElement(fresh,id)?.notes).toBeTruthy();}finally{d.destroy();fresh.destroy();}
 }),{numRuns:Number(process.env.FUZZ_RUNS||100)});
});
