import { test, expect, vi } from 'vitest';
import * as Y from 'yjs';
import { createElement, patchElement, readElementRecord, ELEMENT_FIELDS_MAP } from '@inkwell/shared/modules/breakdown';
const sync = (a:Y.Doc,b:Y.Doc) => { Y.applyUpdate(b,Y.encodeStateAsUpdate(a)); Y.applyUpdate(a,Y.encodeStateAsUpdate(b)); };
for (const lead of [86400_000, 86400_000-1]) test(`B54 observed accepted future stamp ${lead} permits successive honest writes`,()=>{
 vi.spyOn(Date,'now').mockReturnValue(1800000000000);
 const a=new Y.Doc(),b=new Y.Doc();a.clientID=900;b.clientID=1000;
 try {
 const id=createElement(a,'props','Lamp');
 a.getMap(ELEMENT_FIELDS_MAP).set(`${id}|source|900`,{v:'skewed',t:Date.now()+lead});sync(a,b);
 expect(readElementRecord(b,id)?.source).toBe('skewed');
 patchElement(b,id,{name:'Lamp',category:'props'},{source:'honest later'});sync(a,b);
 expect(readElementRecord(a,id)?.source).toBe('honest later');
 patchElement(a,id,{name:'Lamp',category:'props'},{source:'honest latest'});sync(a,b);
 expect(readElementRecord(b,id)?.source).toBe('honest latest');
 } finally {a.destroy();b.destroy();vi.restoreAllMocks();}
});
test('B34 B54 identical merged fields resolve equally on clocks 25 hours apart',()=>{
 const now=1800000000000;vi.spyOn(Date,'now').mockReturnValue(now);
 const a=new Y.Doc(),b=new Y.Doc();
 try {
 const id=createElement(a,'props','Clock');
 a.getMap(ELEMENT_FIELDS_MAP).set(`${id}|source|old`,{v:'old',t:now-3*86400_000});
 a.getMap(ELEMENT_FIELDS_MAP).set(`${id}|source|fast`,{v:'new',t:now+3600_000});sync(a,b);
 const first=readElementRecord(a,id)?.source;
 vi.spyOn(Date,'now').mockReturnValue(now-86400_000);
 expect(readElementRecord(b,id)?.source).toBe(first);
 }finally {a.destroy();b.destroy();vi.restoreAllMocks();}
});
