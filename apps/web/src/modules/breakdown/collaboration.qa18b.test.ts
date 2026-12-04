import {test,expect} from 'vitest';
import * as Y from 'yjs';
import { createElement, patchElement, resolveElement, removeElement, elementRecordsById } from '@inkwell/shared/modules/breakdown';
import {renameElement} from './rename';
import {breakdownEdit,breakdownHistory} from './history';
import {DocValidator} from '../../../../server/src/docValidators';

const merge=(ds:Y.Doc[])=>{const updates=ds.map(d=>Y.encodeStateAsUpdate(d));for(const d of ds)for(const u of updates)Y.applyUpdate(d,u);};
for(const order of [[0,1,2],[2,1,0],[1,0,2]])test(`B20 B24 B30 B35 three offline field histories survive rename and server reload order ${order}`,()=>{
 const seed=new Y.Doc();const id=createElement(seed,'props','Key');patchElement(seed,id,{name:'Key',category:'props'},{source:'initial'});
 const ds=order.map(()=>{const d=new Y.Doc();Y.applyUpdate(d,Y.encodeStateAsUpdate(seed));return d;});
 try{
 breakdownEdit(ds[0],()=>patchElement(ds[0],id,{name:'Key',category:'props'},{source:'Alice'}));
 breakdownEdit(ds[1],()=>patchElement(ds[1],id,{name:'Key',category:'props'},{notes:'Bob'}));
 breakdownEdit(ds[2],()=>renameElement(ds[2],[],id,'Master key'));
 const validator=new DocValidator(seed,'project');
 for(const i of order){Y.applyUpdate(seed,Y.encodeStateAsUpdate(ds[i]));validator.run();}
 merge([seed,...ds]);
 for(const d of ds)expect(resolveElement(d,id)).toMatchObject({name:'Master key',source:'Alice',notes:'Bob'});
 breakdownHistory(ds[0]).undo();merge(ds);expect(resolveElement(ds[1],id)).toMatchObject({name:'Master key',source:'initial',notes:'Bob'});
 breakdownHistory(ds[0]).redo();merge(ds);expect(resolveElement(ds[2],id)).toMatchObject({name:'Master key',source:'Alice',notes:'Bob'});
 const fresh=new Y.Doc();Y.applyUpdate(fresh,Y.encodeStateAsUpdate(ds[0]));new DocValidator(fresh,'project').run();expect(resolveElement(fresh,id)).toMatchObject({name:'Master key',source:'Alice',notes:'Bob'});fresh.destroy();
 }finally{seed.destroy();ds.forEach(d=>d.destroy());}
});

test('B36 B40 three offline recreations never share a deleted identity or accept its stale fields',()=>{
 const seed=new Y.Doc(),id=createElement(seed,'props','Radio');removeElement(seed,id);
 const ds=Array.from({length:3},()=>{const d=new Y.Doc();Y.applyUpdate(d,Y.encodeStateAsUpdate(seed));return d;});
 try{
 const ids=ds.map(d=>createElement(d,'props','Radio'));expect(new Set(ids).size).toBe(3);expect(ids).not.toContain(id);
 for(const d of ds)patchElement(d,id,{name:'Radio',category:'props'},{notes:'stale deleted record'});
 merge(ds);for(const d of ds){expect(resolveElement(d,id)).toBeUndefined();expect(Object.values(elementRecordsById(d)).every(r=>r.notes!=='stale deleted record')).toBe(true);}
 }finally{seed.destroy();ds.forEach(d=>d.destroy());}
});
