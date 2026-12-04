import {test,expect} from 'vitest';
import * as Y from 'yjs';
import { createElement, patchElement, resolveElement, removeElement, addManualItem, readSceneRecords } from '@inkwell/shared/modules/breakdown';
import {renameElement} from './rename';
import {breakdownEdit,breakdownHistory} from './history';
import {DocValidator} from '../../../../server/src/docValidators';
const permutations=(xs:number[]):number[][]=>xs.length?xs.flatMap((x,i)=>permutations(xs.filter((_,j)=>i!==j)).map(p=>[x,...p])):[[]];
for(const order of permutations([0,1,2,3]))test(`four offline copies mix rename, old-name addition, field edits and deletion delivery ${order}`,()=>{
 const seed=new Y.Doc(),id=createElement(seed,'props','Radio');
 const ds=Array.from({length:4},()=>{const d=new Y.Doc();Y.applyUpdate(d,Y.encodeStateAsUpdate(seed));return d;});
 try{
 expect(renameElement(ds[0],[],id,'Walkie')).toBeNull();
 breakdownEdit(ds[1],()=>addManualItem(ds[1],'script','scene',{name:'Radio',category:'props',elementId:id}));
 breakdownEdit(ds[2],()=>patchElement(ds[2],id,{name:'Radio',category:'props'},{source:'Offline supplier',notes:'Offline continuity'}));
 breakdownEdit(ds[3],()=>removeElement(ds[3],id));
 const updates=ds.map(d=>Y.encodeStateAsUpdate(d));
 const merge=()=>{const us=[seed,...ds].map(d=>Y.encodeStateAsUpdate(d));for(const d of [seed,...ds])for(const u of us)Y.applyUpdate(d,u);};
 for(const i of order){Y.applyUpdate(seed,updates[i]);new DocValidator(seed,'project').run();}
 merge();
 for(const d of [seed,...ds])expect(resolveElement(d,id)).toBeUndefined();
 // A stale sheet reference must survive as an orphan, never attach to a new same-name record.
 const replacement=createElement(ds[0],'props','Radio');expect(replacement).not.toBe(id);merge();
 for(const d of [seed,...ds]){
 expect(resolveElement(d,replacement)?.source).not.toBe('Offline supplier');
 expect(readSceneRecords(d,'script').scene.items[0].elementId).toBe(id);
 }
 breakdownHistory(ds[2]).undo();merge();
 expect(resolveElement(seed,id)).toBeUndefined();
 breakdownHistory(ds[2]).redo();merge();
 const fresh=new Y.Doc();try{Y.applyUpdate(fresh,Y.encodeStateAsUpdate(seed));new DocValidator(fresh,'project').run();expect(resolveElement(fresh,id)).toBeUndefined();expect(resolveElement(fresh,replacement)?.name).toBe('Radio');}finally{fresh.destroy();}
 }finally{for(const d of [seed,...ds])d.destroy();}
});
