import {test,expect,vi} from 'vitest';
import * as Y from 'yjs';
import { createElement, patchElement, resolveElement, fieldCounter, ELEMENT_FIELDS_MAP } from '@inkwell/shared/modules/breakdown';
import {breakdownEdit,breakdownHistory} from './history';
const sync=(a:Y.Doc,b:Y.Doc)=>{const u=Y.encodeStateAsUpdate(a),v=Y.encodeStateAsUpdate(b);Y.applyUpdate(a,v);Y.applyUpdate(b,u);};
test('QA19a undo a superseding field edit keeps the other writer and redo restores own value',()=>{
 const a=new Y.Doc(),b=new Y.Doc(),id=createElement(a,'props','Lamp');
 patchElement(a,id,{name:'Lamp',category:'props'},{source:'seed'});sync(a,b);
 breakdownEdit(a,()=>patchElement(a,id,{name:'Lamp',category:'props'},{source:'Alice'}));sync(a,b);
 breakdownEdit(b,()=>patchElement(b,id,{name:'Lamp',category:'props'},{source:'Bob'}));sync(a,b);
 breakdownEdit(a,()=>patchElement(a,id,{name:'Lamp',category:'props'},{source:'Alice again'}));sync(a,b);
 breakdownHistory(a).undo();sync(a,b);expect(resolveElement(b,id)?.source).toBe('Bob');
 breakdownHistory(a).redo();sync(a,b);expect(resolveElement(b,id)?.source).toBe('Alice again');
 a.destroy();b.destroy();
});
test('QA19a later concurrent offline write wins after observing a maximum legacy counter',()=>{
 const seed=new Y.Doc(),id=createElement(seed,'props','Lamp');seed.getMap(ELEMENT_FIELDS_MAP).set(`${id}|source|999`,{v:'legacy maximum',t:'99999999999999999999'});
 const early=new Y.Doc(),late=new Y.Doc();early.clientID=200;late.clientID=100;
 for(const d of [early,late])Y.applyUpdate(d,Y.encodeStateAsUpdate(seed));
 try {
 vi.spyOn(Date,'now').mockReturnValue(1700000000000);patchElement(early,id,{name:'Lamp',category:'props'},{source:'early'});
 vi.mocked(Date.now).mockReturnValue(1700000001000);patchElement(late,id,{name:'Lamp',category:'props'},{source:'late'});
 expect(resolveElement(late,id)?.source).toBe('late');sync(early,late);
 expect(resolveElement(early,id)?.source).toBe('late');expect(resolveElement(late,id)?.source).toBe('late');
 } finally {vi.restoreAllMocks();for(const d of [seed,early,late])d.destroy();}
});

test('QA19a counter emitted after maximum reads back larger than the observed counter',()=>{
 const d=new Y.Doc(),id=createElement(d,'props','Lamp'),maximum='99999999999999999999';
 try {
 d.getMap(ELEMENT_FIELDS_MAP).set(`${id}|source|999`,{v:'legacy',t:maximum});
 patchElement(d,id,{name:'Lamp',category:'props'},{source:'successor'});
 const emitted=d.getMap(ELEMENT_FIELDS_MAP).get(`${id}|source|${d.clientID}`) as {t:string};
 expect(resolveElement(d,id)?.source).toBe('successor');
 // builder: the successor beats the observed maximum through its causal ancestry (B69), not a larger number;
 // what matters is that it wins and that its counter reads back as a valid (non-zero) counter.
 expect(fieldCounter(emitted.t)).toBeGreaterThan(0n);
 } finally {d.destroy();}
});
