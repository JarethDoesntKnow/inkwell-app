import { test, expect, vi } from 'vitest';
import * as Y from 'yjs';
import { createElement, patchElement, elementRecordsById, removeElement, addManualItem, readSceneRecords, resolveElement } from '@inkwell/shared/modules/breakdown';
import { renameElement } from './rename';
import { breakdownEdit, breakdownHistory } from './history';
function clone(a:Y.Doc){const b=new Y.Doc();Y.applyUpdate(b,Y.encodeStateAsUpdate(a));return b;}
function merge(...ds:Y.Doc[]){const us=ds.map(d=>Y.encodeStateAsUpdate(d));for(const d of ds)for(const u of us)Y.applyUpdate(d,u);}
function fixture(){const a=new Y.Doc();const id=createElement(a,'props','Kettle');patchElement(a,id,{name:'Kettle',category:'props'},{source:'original'});return {a,id};}

test('B36 deleted and recreated element has fresh identity and rejects stale offline fields',()=>{
 const {a,id}=fixture(),b=clone(a);removeElement(a,id);const next=createElement(a,'props','Kettle');patchElement(a,next,{name:'Kettle',category:'props'},{source:'new object'});patchElement(b,id,{name:'Kettle',category:'props'},{notes:'belongs to deleted object'});merge(a,b);
 expect.soft(next).not.toBe(id);expect(elementRecordsById(a)[next].notes).toBeUndefined();
});
test('B24 B30 stale identity writes survive three renames and original-name reuse',()=>{
 const {a,id}=fixture(),b=clone(a),c=clone(a);for(const name of ['Copper','Silver','Gold'])expect(renameElement(a,[],id,name)).toBeNull();const fresh=createElement(a,'props','Kettle');patchElement(a,fresh,{name:'Kettle',category:'props'},{source:'fresh'});
 patchElement(b,id,{name:'Kettle',category:'props'},{department:'Bob'});patchElement(c,id,{name:'Kettle',category:'props'},{notes:'Carol'});addManualItem(b,'doc','scene',{name:'Kettle',category:'props',elementId:id});merge(a,b,c);
 for(const d of [a,b,c]){expect(elementRecordsById(d)[id]).toMatchObject({name:'Gold',source:'original',department:'Bob',notes:'Carol'});expect(elementRecordsById(d)[fresh]).toMatchObject({name:'Kettle',source:'fresh'});expect(readSceneRecords(d,'doc').scene.items[0].name).toBe('Gold');}
});
test('B20 B34 B35 field undo redo after observed remote rename and skew preserves other writer',()=>{
 const {a,id}=fixture(),b=clone(a);breakdownEdit(a,()=>patchElement(a,id,{name:'Kettle',category:'props'},{source:'Alice'}));merge(a,b);renameElement(b,[],id,'Copper');patchElement(b,id,{name:'Copper',category:'props'},{notes:'Bob'});merge(a,b);breakdownHistory(a).undo();merge(a,b);expect(resolveElement(a,id)).toMatchObject({name:'Copper',source:'original',notes:'Bob'});breakdownHistory(a).redo();merge(a,b);expect(resolveElement(b,id)).toMatchObject({name:'Copper',source:'Alice',notes:'Bob'});
 try{vi.spyOn(Date,'now').mockReturnValue(1);patchElement(a,id,{name:'Copper',category:'props'},{notes:'observed slow clock'});merge(a,b);expect(resolveElement(b,id)?.notes).toBe('observed slow clock');}finally{vi.restoreAllMocks();}
});

import { collectProduction, restoreProduction, scriptWithElementNames } from '@inkwell/shared/modules/breakdown';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { setTagDef } from '@inkwell/shared/modules/tagging-filters';
test('B24 B30 importing an old portable backup after several renames preserves live fields and resolves former references',()=>{
 const {a,id}=fixture(),doc=parseFountain('INT. ROOM - DAY\n\nA kettle.\n');addManualItem(a,'old',doc.blocks[0].id,{name:'Kettle',category:'props',elementId:id});const backup=collectProduction(a,'old',doc)!;
 for(const n of ['Copper','Silver','Gold'])renameElement(a,[],id,n);patchElement(a,id,{name:'Gold',category:'props'},{source:'current supplier',notes:'current notes'});
 restoreProduction(a,'imported',doc,backup);expect(Object.values(elementRecordsById(a))).toHaveLength(1);expect(elementRecordsById(a)[id]).toMatchObject({name:'Gold',source:'current supplier',notes:'current notes'});expect(readSceneRecords(a,'imported')[doc.blocks[0].id].items[0].name).toBe('Gold');
});
