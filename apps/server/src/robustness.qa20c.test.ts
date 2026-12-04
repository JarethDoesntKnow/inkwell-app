import {test,expect} from 'vitest';
import * as Y from 'yjs';
import fc from 'fast-check';
import { createElement, patchElement, resolveElement } from '@inkwell/shared/modules/breakdown';
import {validateDocument} from './docValidators.js';
import {jsonText} from './safeJson.js';

test('QA20c causal cycles, duplicate ancestors and hostile counter widths retain a readable field and honest neighbors after wire reload',()=>{
 fc.assert(fc.property(fc.integer({min:1,max:8}),fc.integer({min:1,max:2000}),fc.boolean(),(count,width,reverse)=>{
  const d=new Y.Doc(),id=createElement(d,'props','Lamp'),neighbor=createElement(d,'props','Neighbor');
  patchElement(d,neighbor,{name:'Neighbor',category:'props'},{notes:'HONEST_NEIGHBOR'});
  const fields=d.getMap('elementFields');
  const writes=Array.from({length:count},(_,i)=>({key:`${id}|notes|${i+1}`,value:{v:`cycle-${i}`,t:'9'.repeat(width),sup:{w:`${id}|notes|${(i+1)%count+1}`,t:'9'.repeat(width)},ancestors:[{w:`${id}|notes|${i+1}`,t:'9'.repeat(width)}]}}));
  for(const w of reverse?writes.reverse():writes)fields.set(w.key,w.value);
  validateDocument(d,'project');
  expect(resolveElement(d,id)?.notes).toMatch(/^cycle-/);
  patchElement(d,id,{name:'Lamp',category:'props'},{notes:'HONEST_SUCCESSOR'});
  const before=jsonText(fields);validateDocument(d,'project');expect(jsonText(fields)).toBe(before);
  const fresh=new Y.Doc();Y.applyUpdate(fresh,Y.encodeStateAsUpdate(d));validateDocument(fresh,'project');
  expect(resolveElement(fresh,id)?.notes).toBe('HONEST_SUCCESSOR');expect(resolveElement(fresh,neighbor)?.notes).toBe('HONEST_NEIGHBOR');
  d.destroy();fresh.destroy();
 }),{numRuns:Number(process.env.FUZZ_RUNS||200)});
});
