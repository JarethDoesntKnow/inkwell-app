// builder: stable identities keep raw tags and record keys unchanged; resolve display names through project records.
import { createElement, scriptWithElementNames } from '@inkwell/shared/modules/breakdown';
import { ydocToScript } from '@inkwell/shared/kernel';
import {test, expect} from 'vitest';
import * as Y from 'yjs';
import fc from 'fast-check';
import { addManualItem, elementKey, patchElement, readElementRecords, readSceneRecords, removeManualItem, setSceneNotes, moveSceneRecord, removeSceneRecord } from '@inkwell/shared/modules/breakdown';
import { setTagDef } from '@inkwell/shared/modules/tagging-filters';
import { readTags } from '@inkwell/shared/kernel';
import {breakdownEdit, breakdownHistory} from './history.js';
import {renameElement} from './rename.js';

test('QA8a offline field edit racing rename stays on one renamed record',()=>{
 const p=new Y.Doc(); const key=elementKey('props','Lamp');
 patchElement(p,key,{name:'Lamp',category:'props'},{status:'Ready'});
 const offline=new Y.Doc();Y.applyUpdate(offline,Y.encodeStateAsUpdate(p));
 expect(renameElement(p,[],key,'Lantern')).toBeNull();
 patchElement(offline,key,{name:'Lamp',category:'props'},{source:'Rental house'});
 Y.applyUpdate(p,Y.encodeStateAsUpdate(offline));Y.applyUpdate(offline,Y.encodeStateAsUpdate(p));
 for(const doc of [p,offline]){
 const records=readElementRecords(doc);
 expect(Object.keys(records)).toEqual([elementKey('props','Lantern')]);
 expect(records[elementKey('props','Lantern')]).toMatchObject({status:'Ready',source:'Rental house'});
 }
});

test('QA8a arbitrary repeated renames forward stale manual items and tags to final name',()=>{
 fc.assert(fc.property(fc.integer({min:21,max:45}), count=>{
 const p=new Y.Doc(); const script=new Y.Doc();
 patchElement(p,elementKey('props','Item0'),{name:'Item0',category:'props'},{notes:'Keep'});
 for(let i=0;i<count;i++)expect(renameElement(p,[script],elementKey('props',`Item${i}`),`Item${i+1}`)).toBeNull();
 // A disconnected writer's old-name additions arrive after all renames.
 p.getMap('breakdown').set('d|s|i|'+elementKey('props','Item0'),{name:'Item0',category:'props'});
 script.getMap('meta').set('tag:late',{id:'late',name:'Item0',category:'props',element:true,color:'#abcdef'});
 expect(readSceneRecords(p,'d').s.items).toEqual([{category:'props',name:`Item${count}`}]);
 expect.soft(scriptWithElementNames(p, ydocToScript(script)).meta.tags![0].name).toBe(`Item${count}`);
 }),{numRuns:50});
});

test('QA8a rename back and rename to a former name retain fields and manual attribution',()=>{
 const p=new Y.Doc();const s=new Y.Doc();
 addManualItem(p,'d','scene',{category:'props',name:'A'});
 setTagDef(s,{id:'tag',name:'A',category:'props',element:true,color:'#abcdef'});
 patchElement(p,elementKey('props','A'),{name:'A',category:'props'},{notes:'Notes',status:'Ready',source:'Source',department:'Art'});
 for(const [from,to] of [['A','B'],['B','C'],['C','A'],['A','B']])expect(renameElement(p,[s],elementKey('props',from),to)).toBeNull();
 expect(readSceneRecords(p,'d').scene.items).toEqual([{category:'props',name:'B'}]);
 expect(scriptWithElementNames(p, ydocToScript(s)).meta.tags![0].name).toBe('B');
 expect(Object.values(readElementRecords(p))).toEqual([{name:'B',category:'props',notes:'Notes',status:'Ready',source:'Source',department:'Art'}]);
});

test('QA8a removing a forwarded late manual item removes the displayed item',()=>{
 const p=new Y.Doc();
 patchElement(p,elementKey('props','Lamp'),{name:'Lamp',category:'props'},{});
 renameElement(p,[],elementKey('props','Lamp'),'Lantern');
 p.getMap('breakdown').set('d|s|i|'+elementKey('props','Lamp'),{name:'Lamp',category:'props'});
 expect(readSceneRecords(p,'d').s.items).toEqual([{category:'props',name:'Lantern'}]);
 removeManualItem(p,'d','s',elementKey('props','Lantern'));
 expect(readSceneRecords(p,'d').s?.items||[]).toEqual([]);
});

test('QA8a property move and discard undo redo restore both sheets exactly',()=>{
 fc.assert(fc.property(fc.string({minLength:1,maxLength:80}),fc.string({minLength:1,maxLength:80}),fc.boolean(),(a,b,move)=>{
 const p=new Y.Doc();setSceneNotes(p,'d','one',a);setSceneNotes(p,'d','two',b);
 addManualItem(p,'d','one',{category:'props',name:'A'});addManualItem(p,'d','two',{category:'props',name:'B'});
 const state=()=>JSON.stringify(readSceneRecords(p,'d'));
 const before=state(); const h=breakdownHistory(p);
 breakdownEdit(p,()=>move?moveSceneRecord(p,'d','one','two'):removeSceneRecord(p,'d','one'));
 h.stopCapturing();const after=state();h.undo();expect(state()).toBe(before);h.redo();expect(state()).toBe(after);h.undo();expect(state()).toBe(before);
 }),{numRuns:1000});
});
