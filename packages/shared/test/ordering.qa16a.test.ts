import {test,expect,vi} from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import { createElement, patchElement, resolveElement, ELEMENT_FIELDS_MAP } from '@inkwell/shared/modules/breakdown';
import {DocValidator} from '../../../apps/server/src/docValidators.js';

// A server receiving an offline batch must retain the ordering of its counters.
test('QA16a server bounding preserves an observed later write regardless of writer identity',()=>{
 fc.assert(fc.property(fc.integer({min:25,max:38}), digits=>{
  const server=new Y.Doc();const id=createElement(server,'props','Lamp');
  const validator=new DocValidator(server,'project');
  const client=new Y.Doc();client.clientID=1;Y.applyUpdate(client,Y.encodeStateAsUpdate(server));
  client.getMap(ELEMENT_FIELDS_MAP).set(`${id}|source|9999999999`,{v:'hostile earlier',t:'9'.repeat(digits)});
  patchElement(client,id,{name:'Lamp',category:'props'},{source:'honest observed later'});
  expect(resolveElement(client,id)?.source).toBe('honest observed later');
  Y.applyUpdate(server,Y.encodeStateAsUpdate(client));validator.run();
  Y.applyUpdate(client,Y.encodeStateAsUpdate(server));
  for(const doc of [server,client])expect(resolveElement(doc,id)?.source).toBe('honest observed later');
  client.destroy();server.destroy();
 }),{numRuns:Number(process.env.FUZZ_RUNS||50)});
});

test('QA16a sane-clock offline edits preserve newer winner through bounding and reload',()=>{
 const clock=vi.spyOn(Date,'now');
 try {
 const server=new Y.Doc();const id=createElement(server,'props','Lamp');const validator=new DocValidator(server,'project');
 const a=new Y.Doc();const b=new Y.Doc();a.clientID=4000;b.clientID=1;
 for(const doc of [a,b])Y.applyUpdate(doc,Y.encodeStateAsUpdate(server));
 clock.mockReturnValue(1800000000000);patchElement(a,id,{name:'Lamp',category:'props'},{source:'earlier'});
 clock.mockReturnValue(1800000000001);patchElement(b,id,{name:'Lamp',category:'props'},{source:'later'});
 Y.applyUpdate(server,Y.encodeStateAsUpdate(a));validator.run();Y.applyUpdate(server,Y.encodeStateAsUpdate(b));validator.run();
 const fresh=new Y.Doc();Y.applyUpdate(fresh,Y.encodeStateAsUpdate(server));new DocValidator(fresh,'project');
 clock.mockReturnValue(Number.MAX_SAFE_INTEGER);
 expect(resolveElement(fresh,id)?.source).toBe('later');
 for(const d of [a,b,server,fresh])d.destroy();
 } finally {clock.mockRestore();}
});

test('QA16a observed write beats the largest accepted forty-digit counter',()=>{
 const doc=new Y.Doc();doc.clientID=1;const id=createElement(doc,'props','Lamp');
 doc.getMap(ELEMENT_FIELDS_MAP).set(`${id}|source|9999999999`,{v:'hostile maximum',t:'9'.repeat(40)});
 expect(resolveElement(doc,id)?.source).toBe('hostile maximum');
 patchElement(doc,id,{name:'Lamp',category:'props'},{source:'later observed'});
 expect(resolveElement(doc,id)?.source).toBe('later observed');doc.destroy();
});
