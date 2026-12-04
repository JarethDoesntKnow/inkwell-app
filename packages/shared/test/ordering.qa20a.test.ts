import {test,expect,vi} from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import { createElement, patchElement, resolveElement, ELEMENT_FIELDS_MAP } from '@inkwell/shared/modules/breakdown';
import {DocValidator} from '../../../apps/server/src/docValidators.js';

function run(lead:number){
 const seed=new Y.Doc(), early=new Y.Doc(), late=new Y.Doc();
 const now=1700000000000;
 try {
 vi.spyOn(Date,'now').mockReturnValue(now);
 const id=createElement(seed,'props','Lamp');
 seed.getMap(ELEMENT_FIELDS_MAP).set(`${id}|source|999`,{v:'legacy future',t:String(now+lead)});
 early.clientID=200;late.clientID=100;
 for(const d of [early,late])Y.applyUpdate(d,Y.encodeStateAsUpdate(seed));
 patchElement(early,id,{name:'Lamp',category:'props'},{source:'early'});
 vi.mocked(Date.now).mockReturnValue(now+1000);
 patchElement(late,id,{name:'Lamp',category:'props'},{source:'late'});
 const relay=new Y.Doc();
 try {
 const guard=new DocValidator(relay,'project');
 for(const d of [late,early]){Y.applyUpdate(relay,Y.encodeStateAsUpdate(d));guard.run();}
 expect(resolveElement(relay,id)?.source).toBe('late');
 const fresh=new Y.Doc();try{Y.applyUpdate(fresh,Y.encodeStateAsUpdate(relay));expect(resolveElement(fresh,id)?.source).toBe('late');}finally{fresh.destroy();}
 }finally{relay.destroy();}
 }finally{vi.restoreAllMocks();seed.destroy();early.destroy();late.destroy();}
}
for(const lead of [60000,3600000,86400001,86401001,1e12])test(`QA20a concurrent offline edits remain chronological after legacy clock lead ${lead}ms`,()=>run(lead));
test('QA20a fuzz concurrent chronology across the accepted future-counter window',()=>{
 fc.assert(fc.property(fc.integer({min:1001,max:86400000}),lead=>run(lead)),{numRuns:Number(process.env.FUZZ_RUNS||100)});
});
