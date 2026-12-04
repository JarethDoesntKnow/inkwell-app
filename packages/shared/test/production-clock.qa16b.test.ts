import {test, expect, vi} from 'vitest';
import * as Y from 'yjs';
import { createElement, patchElement, readElementRecord, removeElement, addManualItem, readSceneRecords } from '@inkwell/shared/modules/breakdown';
const merge=(docs:Y.Doc[])=>{const updates=docs.map(d=>Y.encodeStateAsUpdate(d));for(const d of docs)for(const u of updates)Y.applyUpdate(d,u);};
for(const skew of [-864000000,864000000]) test(`B24 B30 B34 B40 B57 three offline writers, rename, additions, fields and deletion with clock skew ${skew}`,()=>{
 const docs=[new Y.Doc(),new Y.Doc(),new Y.Doc()];
 try{
 const id=createElement(docs[0],'props','Umbrella');merge(docs);
 const clock=vi.spyOn(Date,'now').mockReturnValue(1800000000000+skew);
 patchElement(docs[0],id,{name:'Umbrella',category:'props'},{name:'Parasol'});
 patchElement(docs[1],id,{name:'Umbrella',category:'props'},{source:'Bob supplier'});
 patchElement(docs[2],id,{name:'Umbrella',category:'props'},{notes:'Carol notes'});
 addManualItem(docs[2],'doc','scene',{name:'Umbrella',category:'props',elementId:id});merge(docs);
 clock.mockReturnValue(1);
 patchElement(docs[1],id,{name:'Parasol',category:'props'},{source:'observed later'});merge(docs);
 for(const d of docs){expect(readElementRecord(d,id)).toMatchObject({name:'Parasol',source:'observed later',notes:'Carol notes'});expect(readSceneRecords(d,'doc').scene.items[0].name).toBe('Parasol');}
 clock.mockReturnValue(Number.MAX_SAFE_INTEGER);
 for(const d of docs)expect(readElementRecord(d,id)?.source).toBe('observed later');
 removeElement(docs[0],id);const fresh=createElement(docs[0],'props','Umbrella');
 patchElement(docs[2],id,{name:'Parasol',category:'props'},{source:'stale deleted identity'});merge(docs);
 for(const d of docs){expect(fresh).not.toBe(id);expect(readElementRecord(d,fresh)?.source).toBeUndefined();}
 }finally{vi.restoreAllMocks();docs.forEach(d=>d.destroy());}
});
