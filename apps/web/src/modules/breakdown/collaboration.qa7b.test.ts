// builder: stable identities keep raw tags and record keys unchanged; resolve display names through project records.
import { createElement, scriptWithElementNames } from '@inkwell/shared/modules/breakdown';
import { ydocToScript } from '@inkwell/shared/kernel';
import { test, expect } from 'vitest';
import * as Y from 'yjs';
import { patchElement, addManualItem, readSceneRecords, readElementRecords } from '@inkwell/shared/modules/breakdown';
import { breakdownEdit, breakdownHistory } from './history.js';
function pair() { const a=new Y.Doc(); patchElement(a,'props:kettle',{name:'Kettle',category:'props'},{source:'original',department:'original'}); const b=new Y.Doc();Y.applyUpdate(b,Y.encodeStateAsUpdate(a));return [a,b]; }
function merge(a:Y.Doc,b:Y.Doc) {const x=Y.encodeStateAsUpdate(a),y=Y.encodeStateAsUpdate(b);Y.applyUpdate(a,y);Y.applyUpdate(b,x);}
test('B18 offline edits to different element fields both survive',()=>{
 const [a,b]=pair();patchElement(a,'props:kettle',{name:'Kettle',category:'props'},{source:'Alice supplier'});patchElement(b,'props:kettle',{name:'Kettle',category:'props'},{department:'Bob department'});merge(a,b);
 // builder: fields are now stored one key per field; read the record through the public reader
 expect(readElementRecords(a)['props:kettle']).toMatchObject({source:'Alice supplier',department:'Bob department'});
});
test('B20 undoing own element field preserves a later remote field edit',()=>{
 const [a,b]=pair();breakdownEdit(a,()=>patchElement(a,'props:kettle',{name:'Kettle',category:'props'},{source:'Alice supplier'}));merge(a,b);
 breakdownEdit(b,()=>patchElement(b,'props:kettle',{name:'Kettle',category:'props'},{department:'Bob department'}));merge(a,b);breakdownHistory(a).undo();merge(a,b);
 expect(readElementRecords(a)['props:kettle']).toMatchObject({source:'original',department:'Bob department'});
});
test('B20 undo and redo manual additions retain remote additions',()=>{
 const [a,b]=pair();breakdownEdit(a,()=>addManualItem(a,'d','s',{category:'props',name:'Alice'}));breakdownEdit(b,()=>addManualItem(b,'d','s',{category:'props',name:'Bob'}));merge(a,b);breakdownHistory(a).undo();merge(a,b);
 expect(readSceneRecords(a,'d').s.items.map(x=>x.name)).toEqual(['Bob']);breakdownHistory(a).redo();merge(a,b);expect(readSceneRecords(a,'d').s.items.map(x=>x.name).sort()).toEqual(['Alice','Bob']);
});

import { readMeta } from '@inkwell/shared/kernel';
import { setTagDef } from '@inkwell/shared/modules/tagging-filters';
import { renameElement } from './rename.js';
test('B13 rename concurrent with tagging retains one element identity',()=>{
 const [projectA,projectB]=pair();const scriptA=new Y.Doc();setTagDef(scriptA,{id:'original',name:'Kettle',category:'Props',color:'#fff',element:true});const scriptB=new Y.Doc();Y.applyUpdate(scriptB,Y.encodeStateAsUpdate(scriptA));
 expect(renameElement(projectA,[scriptA],'props:kettle','Copper kettle')).toBeNull();setTagDef(scriptB,{id:'concurrent',name:'Kettle',category:'Props',color:'#fff',element:true});merge(scriptA,scriptB);merge(projectA,projectB);
 expect(scriptWithElementNames(projectA, ydocToScript(scriptA)).meta.tags?.map(t=>t.name)).toEqual(['Copper kettle','Copper kettle']);
});
