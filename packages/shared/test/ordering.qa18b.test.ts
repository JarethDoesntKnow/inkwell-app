import {test,expect,vi} from 'vitest';
import * as Y from 'yjs';
import { createElement, patchElement, resolveElement, ELEMENT_FIELDS_MAP } from '@inkwell/shared/modules/breakdown';
import {DocValidator} from '../../../apps/server/src/docValidators';

for(const reversed of [false,true])test(`B54 B65 observed successor across 10000-digit boundary arrival reversed=${reversed}`,()=>{
 const clock=vi.spyOn(Date,'now').mockReturnValue(1800000000000),seed=new Y.Doc();
 const id=createElement(seed,'props','Clock'),initial=Y.encodeStateAsUpdate(seed);
 const older=new Y.Doc();Y.applyUpdate(older,initial);
 older.getMap(ELEMENT_FIELDS_MAP).set(`${id}|source|${older.clientID}`,{v:'observed older',t:'9'.repeat(10000)});
 const newer=new Y.Doc();Y.applyUpdate(newer,Y.encodeStateAsUpdate(older));
 patchElement(newer,id,{name:'Clock',category:'props'},{source:'honest successor'});
 const successor=newer.getMap<any>(ELEMENT_FIELDS_MAP).get(`${id}|source|${newer.clientID}`);
 // builder: hostile counters are inert; honest counters stay small and carry causal identity.
 expect(String(successor.t).length).toBeLessThanOrEqual(20);
 // builder: preserve the original writer identities in the independent relays.
 // Independent relays can deliver these per-field writes without each other's Yjs structs.
 const a=new Y.Doc(),b=new Y.Doc(),server=new Y.Doc();for(const d of [a,b,server])Y.applyUpdate(d,initial);
 a.getMap(ELEMENT_FIELDS_MAP).set(`${id}|source|${older.clientID}`,{v:'observed older',t:'9'.repeat(10000)});
 b.getMap(ELEMENT_FIELDS_MAP).set(`${id}|source|${newer.clientID}`,successor);
 try{
 const validator=new DocValidator(server,'project');
 for(const d of reversed?[b,a]:[a,b]){Y.applyUpdate(server,Y.encodeStateAsUpdate(d));validator.run();}
 expect(resolveElement(server,id)?.source).toBe('honest successor');
 }finally{clock.mockRestore();for(const d of [seed,older,newer,a,b,server])d.destroy();}
});
