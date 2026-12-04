import {test,expect,vi} from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import { createElement, patchElement, resolveElement, ELEMENT_FIELDS_MAP } from '@inkwell/shared/modules/breakdown';
import {DocValidator} from '../../../apps/server/src/docValidators.js';

for(const reversed of [false,true]) test(`QA17a observed successor survives separate delivery reversed=${reversed}`,()=>{
 fc.assert(fc.property(fc.integer({min:25,max:200}),digits=>{
  const clock=vi.spyOn(Date,'now').mockReturnValue(1800000000000);
  const server=new Y.Doc();const id=createElement(server,'props','Lamp');const validator=new DocValidator(server,'project');
  const earlier=new Y.Doc();earlier.clientID=9000;Y.applyUpdate(earlier,Y.encodeStateAsUpdate(server));
  earlier.getMap(ELEMENT_FIELDS_MAP).set(`${id}|source|9000`,{v:'earlier',t:'9'.repeat(digits)});
  const later=new Y.Doc();later.clientID=1;Y.applyUpdate(later,Y.encodeStateAsUpdate(earlier));
  const observed=Y.encodeStateVector(later);
  patchElement(later,id,{name:'Lamp',category:'props'},{source:'observed successor'});
  const first=Y.encodeStateAsUpdate(earlier),second=Y.encodeStateAsUpdate(later,observed);
  try {
   for(const update of reversed?[second,first]:[first,second]){Y.applyUpdate(server,update);validator.run();}
   Y.applyUpdate(later,Y.encodeStateAsUpdate(server));Y.applyUpdate(earlier,Y.encodeStateAsUpdate(server));
   for(const doc of [server,later,earlier])expect(resolveElement(doc,id)?.source).toBe('observed successor');
  } finally {clock.mockRestore();for(const doc of [server,later,earlier])doc.destroy();}
 }),{numRuns:Number(process.env.FUZZ_RUNS||100)});
});

test('QA17a older offline hostile write cannot defeat observed successor delivered first',()=>{
 const server=new Y.Doc();const id=createElement(server,'props','Lamp');const validator=new DocValidator(server,'project');
 const seed=Y.encodeStateAsUpdate(server);
 const old=new Y.Doc();old.clientID=9000;Y.applyUpdate(old,seed);
 old.getMap(ELEMENT_FIELDS_MAP).set(`${id}|source|9000`,{v:'older offline',t:'9'.repeat(50)});
 const next=new Y.Doc();next.clientID=1;Y.applyUpdate(next,Y.encodeStateAsUpdate(old));
 patchElement(next,id,{name:'Lamp',category:'props'},{source:'observed successor'});
 // A peer relays the successor field through its own already-synced project copy.
 const relay=new Y.Doc();Y.applyUpdate(relay,seed);
 relay.getMap(ELEMENT_FIELDS_MAP).set(`${id}|source|1`,next.getMap(ELEMENT_FIELDS_MAP).get(`${id}|source|1`));
 Y.applyUpdate(server,Y.encodeStateAsUpdate(relay));validator.run();
 expect(resolveElement(server,id)?.source).toBe('observed successor');
 Y.applyUpdate(server,Y.encodeStateAsUpdate(old));validator.run();
 expect(resolveElement(server,id)?.source).toBe('observed successor');
 for(const doc of [server,old,next,relay])doc.destroy();
});

test('QA17a bounding equal hostile counters preserves the pre-normalization tie winner',()=>{
 const doc=new Y.Doc();const id=createElement(doc,'props','Lamp');const validator=new DocValidator(doc,'project');
 doc.transact(()=>{
  doc.getMap(ELEMENT_FIELDS_MAP).set(`${id}|source|9000`,{v:'higher writer',t:'9'.repeat(50)});
  doc.getMap(ELEMENT_FIELDS_MAP).set(`${id}|source|1`,{v:'lower writer',t:'9'.repeat(50)});
 });
 const before=resolveElement(doc,id)?.source;
 validator.run();expect(resolveElement(doc,id)?.source).toBe(before);doc.destroy();
});
