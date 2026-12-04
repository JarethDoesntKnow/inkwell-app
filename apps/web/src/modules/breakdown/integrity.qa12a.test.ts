import {test,expect} from 'vitest';
import * as Y from 'yjs';
import fc from 'fast-check';
import { createElement, removeElement, resolveElement, addManualItem, readSceneRecords, collectProduction, replaceProduction, patchElement, scriptWithElementNames, restoreProduction, elementRecordsById } from '@inkwell/shared/modules/breakdown';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import {renameElement} from './rename';
import {breakdownHistory,breakdownEdit} from './history';

 test('QA12a local restore after deletion and name reuse never reattributes saved manual item',()=>{
 const p=new Y.Doc(),doc=parseFountain('INT. ROOM - DAY\n\nObject.');const sid=doc.blocks[0].id;
 const original=createElement(p,'props','Alpha');
 addManualItem(p,'d',sid,{name:'Alpha',category:'props',elementId:original});
 const saved=collectProduction(p,'d',doc);
 removeElement(p,original);
 const replacement=createElement(p,'props','Alpha');
 patchElement(p,replacement,{name:'Alpha',category:'props'},{notes:'Replacement only'});
 replaceProduction(p,'d',doc,saved);
 const item=readSceneRecords(p,'d')[sid].items[0];
 expect(item?.elementId).not.toBe(replacement);
 });

 test('QA12a undo delete after name reuse preserves both identities without duplicate names',()=>{
 const p=new Y.Doc(),id=createElement(p,'props','Alpha');breakdownHistory(p);
 breakdownEdit(p,()=>removeElement(p,id));
 const replacement=createElement(p,'props','Alpha');
 breakdownHistory(p).undo();
 expect(resolveElement(p,replacement)?.name).toBe('Alpha');
 expect(Object.values(elementRecordsById(p)).filter(r=>r.name==='Alpha')).toHaveLength(1);
 });

 test('QA12a property local restore after rename and reuse keeps original identity',()=>{
 fc.assert(fc.property(fc.integer({min:1,max:100000}),n=>{
 const p=new Y.Doc(),doc=parseFountain('INT. ROOM - DAY\n\nObject.');const sid=doc.blocks[0].id,name='Alpha '+n;
 const id=createElement(p,'props',name);addManualItem(p,'d',sid,{name,category:'props',elementId:id});
 const saved=collectProduction(p,'d',doc);renameElement(p,[],id,'Bravo '+n);createElement(p,'props',name);
 replaceProduction(p,'d',doc,saved);
 expect(readSceneRecords(p,'d')[sid].items[0].elementId).toBe(id);
 }),{numRuns:100});
 });

 test('QA12a JSON import origin beats current name and preserves target fields',()=>{
 const p=new Y.Doc(),doc=parseFountain('INT. ROOM - DAY\n\nObject.');
 const a=createElement(p,'props','Alpha');patchElement(p,a,{name:'Alpha',category:'props'},{notes:'Target'});
 doc.meta.tags=[{id:'t',name:'Alpha',category:'props',element:true,color:'',elementId:a}];
 (doc.blocks[1] as any).runs=[{text:'object',tags:['t']}];
 const saved=collectProduction(p,'d',doc)!;renameElement(p,[],a,'Bravo');const b=createElement(p,'props','Alpha');
 restoreProduction(p,'copy',doc,saved);
 expect(doc.meta.tags![0].elementId).toBe(a);expect(scriptWithElementNames(p,doc).meta.tags![0].name).toBe('Bravo');
 expect(resolveElement(p,a)?.notes).toBe('Target');expect(resolveElement(p,b)?.name).toBe('Alpha');
 });

 test('QA12a property saved local items never migrate to a deleted identity replacement',()=>{
 fc.assert(fc.property(fc.integer({min:1,max:100000}),fc.boolean(),(n,removed)=>{
 const p=new Y.Doc(),doc=parseFountain('INT. ROOM - DAY\n\nObject.'),name='Prop '+n;
 const sid=doc.blocks[0].id,id=createElement(p,'props',name);
 addManualItem(p,'d',sid,{name,category:'props',elementId:id});
 if(removed)doc.blocks=[];
 const saved=collectProduction(p,'d',doc);removeElement(p,id);
 const replacement=createElement(p,'props',name);replaceProduction(p,'d',doc,saved);
 expect(readSceneRecords(p,'d')[sid].items[0]?.elementId).not.toBe(replacement);
 }),{numRuns:100});
 });
