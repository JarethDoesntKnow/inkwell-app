// builder: stable identities keep raw tags and record keys unchanged; resolve display names through project records.
import { createElement, scriptWithElementNames } from '@inkwell/shared/modules/breakdown';
import { ydocToScript } from '@inkwell/shared/kernel';
import {test,expect} from 'vitest';
import * as Y from 'yjs';
import fc from 'fast-check';
import { addManualItem, elementKey, patchElement, readElementRecords, readSceneRecords, setSceneNotes, sceneIdsInOrder, collectProduction, replaceProduction, restoreProduction, setSceneSnapshot, remapBreakdownDocs, removeSceneRecord } from '@inkwell/shared/modules/breakdown';
import { setTagDef } from '@inkwell/shared/modules/tagging-filters';
import { readTags } from '@inkwell/shared/kernel';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import {renameElement} from './rename';
import {breakdownEdit,breakdownHistory} from './history';
const key=(n:string)=>elementKey('props',n);

test('QA9a undo rename restores script tags together with project sheet',()=>{
 const p=new Y.Doc(),s=new Y.Doc();
 addManualItem(p,'doc','scene',{category:'props',name:'Lamp'});
 setTagDef(s,{id:'t',name:'Lamp',category:'props',element:true,color:'#abcdef'});
 breakdownEdit(p,()=>renameElement(p,[s],key('Lamp'),'Lantern'));
 breakdownHistory(p).undo();
 expect(readSceneRecords(p,'doc').scene.items[0].name).toBe('Lamp');
 expect(readTags(s)[0].name).toBe('Lamp');
});

test('QA9a knowingly recreating old manual name does not steal renamed fields',()=>{
 const p=new Y.Doc(),s=new Y.Doc();
 patchElement(p,key('Lamp'),{name:'Lamp',category:'props'},{notes:'Original lamp record'});
 setTagDef(s,{id:'t',name:'Lamp',category:'props',element:true,color:'#abcdef'});
 renameElement(p,[s],key('Lamp'),'Lantern');
 const reusedId=addManualItem(p,'doc','scene',{category:'props',name:'Lamp'})!;
 patchElement(p,reusedId,{name:'Lamp',category:'props'},{notes:'New lamp record'});
 expect(readElementRecords(p)[key('Lantern')].notes).toBe('Original lamp record');
 expect(readElementRecords(p)[key('Lamp')].notes).toBe('New lamp record');
});

test('QA9a local backup restore recovers deleted scene sheet after discard',()=>{
 const p=new Y.Doc();const doc=parseFountain('INT. ROOM - DAY\n\nQuiet.');const sid=sceneIdsInOrder(doc)[0];
 setSceneNotes(p,'doc',sid,'Deleted sheet continuity');
 doc.blocks=[];
 const backup=collectProduction(p,'doc',doc);
 // Simulate the sheet having been discarded since the backup.
 removeSceneRecord(p,'doc',sid);
 replaceProduction(p,'doc',doc,backup);
 expect(Object.values(readSceneRecords(p,'doc')).map(r=>r.notes)).toContain('Deleted sheet continuity');
});

test('QA9a snapshot-only deleted sheet survives portable export',()=>{
 const p=new Y.Doc();const doc=parseFountain('INT. ROOM - DAY\n\nQuiet.');const sid=sceneIdsInOrder(doc)[0];
 setSceneSnapshot(p,'doc',sid,{number:'1',heading:'INT. ROOM - DAY',hash:'reviewed'});doc.blocks=[];
 const backup=collectProduction(p,'doc',doc);
 const restored=new Y.Doc();restoreProduction(restored,'new',doc,backup);
 expect(Object.values(readSceneRecords(restored,'new'))).toHaveLength(1);
});

test('QA9a renamed cleared field defeats an older offline field',()=>{
 const p=new Y.Doc();patchElement(p,key('Lamp'),{name:'Lamp',category:'props'},{notes:'Old'});
 // builder: field keys now end with the writer's id; find the stored value under any writer
 const oldStamp=([...p.getMap('elementFields').entries()].find(([k])=>k.startsWith(key('Lamp')+'|notes'))![1] as any).t;
 patchElement(p,key('Lamp'),{name:'Lamp',category:'props'},{notes:''});
 renameElement(p,[],key('Lamp'),'Lantern');
 p.getMap('elementFields').set(key('Lamp')+'|notes',{v:'Old',t:oldStamp});
 expect(readElementRecords(p)[key('Lantern')].notes||'').toBe('');
});


test('QA9a fuzz clearing any field before rename rejects stale offline values',()=>{
 fc.assert(fc.property(fc.constantFrom('notes','status','source','department'),fc.string({minLength:1,maxLength:80}),(field,value)=>{
 const p=new Y.Doc();patchElement(p,key('Lamp'),{name:'Lamp',category:'props'},{[field]:value});
 const stamp=([...p.getMap('elementFields').entries()].find(([k])=>k.startsWith(key('Lamp')+'|'+field))![1] as any).t;
 patchElement(p,key('Lamp'),{name:'Lamp',category:'props'},{[field]:''});
 renameElement(p,[],key('Lamp'),'Lantern');
 p.getMap('elementFields').set(key('Lamp')+'|'+field,{v:value,t:stamp});
 expect((readElementRecords(p)[key('Lantern')] as any)[field]||'').toBe('');
 }),{numRuns:100});
});

test('QA9a entity-page rename creates an undo step',()=>{
 const p=new Y.Doc(),s=new Y.Doc();
 addManualItem(p,'doc','scene',{category:'props',name:'Lamp'});
 setTagDef(s,{id:'t',name:'Lamp',category:'props',element:true,color:'#abcdef'});
 const h=breakdownHistory(p);
 // EntityPage calls renameElement directly, without breakdownEdit.
 renameElement(p,[s],key('Lamp'),'Lantern');h.undo();
 expect(readSceneRecords(p,'doc').scene.items[0].name).toBe('Lamp');
 expect(readTags(s)[0].name).toBe('Lamp');
});


test('QA9a duplicate remaps live and deleted sheets and keeps aliases and timestamped fields',()=>{
 const p=new Y.Doc();
 setSceneNotes(p,'one','live','Live note');setSceneNotes(p,'one','removed','Deleted note');
 setSceneNotes(p,'two','live','Other script');
 addManualItem(p,'one','removed',{category:'props',name:'Lamp'});
 patchElement(p,key('Lamp'),{name:'Lamp',category:'props'},{source:'Rental',notes:'Keep fields'});
 renameElement(p,[],key('Lamp'),'Lantern');
 const copy=new Y.Doc();Y.applyUpdate(copy,Y.encodeStateAsUpdate(p));
 remapBreakdownDocs(copy,new Map([['one','copy-one'],['two','copy-two']]));
 expect(readSceneRecords(copy,'copy-one')).toEqual(readSceneRecords(p,'one'));
 expect(readSceneRecords(copy,'copy-two')).toEqual(readSceneRecords(p,'two'));
 expect(Object.keys(readSceneRecords(copy,'one'))).toHaveLength(0);
 expect(readElementRecords(copy)).toEqual(readElementRecords(p));
 expect(copy.getMap('elementFields').toJSON()).toEqual(p.getMap('elementFields').toJSON());
 expect(copy.getMap('elementAliases').toJSON()).toEqual(p.getMap('elementAliases').toJSON());
});
