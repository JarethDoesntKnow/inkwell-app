// builder: read the fuzz environment without requiring Node globals in the browser tsconfig.
import {test,expect} from 'vitest';
import * as Y from 'yjs';
import fc from 'fast-check';
import { createElement, removeElement, patchElement, addManualItem, collectProduction, replaceProduction, readSceneRecords, resolveElement, restoreProduction, withProduction, takeProduction, scriptWithElementNames, elementRecordsById, setSceneNotes, setSceneSnapshot, moveSceneRecord, removeSceneRecord, removeManualItem } from '@inkwell/shared/modules/breakdown';
import { parseFountain, writeJson, parseJson } from '@inkwell/shared/modules/transfer';
import { writeFdx, parseFdx } from '@inkwell/shared/modules/transfer';

for(const format of ['json','fdx'] as const) test(`QA13a recovered deleted element and replacement survive subsequent ${format} round trip`,()=>{
 const p=new Y.Doc(),doc=parseFountain('INT. ROOM - DAY\n\nObject.');const sid=doc.blocks[0].id;
 const original=createElement(p,'props','Alpha');patchElement(p,original,{name:'Alpha',category:'props'},{notes:'ORIGINAL'});
 addManualItem(p,'d',sid,{name:'Alpha',category:'props',elementId:original});
 const saved=collectProduction(p,'d',doc);
 removeElement(p,original);
 const replacement=createElement(p,'props','Alpha');patchElement(p,replacement,{name:'Alpha',category:'props'},{notes:'REPLACEMENT'});
 replaceProduction(p,'d',doc,saved);
 const recovered=readSceneRecords(p,'d')[sid].items[0].elementId!;
 expect(recovered).not.toBe(replacement);expect(resolveElement(p,recovered)?.notes).toBe('ORIGINAL');
 // Both elements are now deliberately used, so neither can be dropped by export.
 addManualItem(p,'d',sid,{name:'Alpha',category:'props',elementId:replacement});
 expect(readSceneRecords(p,'d')[sid].items).toHaveLength(2);
 const portable=collectProduction(p,'d',doc)!;
 expect.soft(Object.values(portable.elements!)).toHaveLength(2);
 const exported=withProduction(scriptWithElementNames(p,doc),portable);
 const back=format==='json'?parseJson(writeJson(exported)):parseFdx(writeFdx(exported));
 const q=new Y.Doc();restoreProduction(q,'copy',back,takeProduction(back));
 const items=readSceneRecords(q,'copy')[back.blocks[0].id].items;
 expect(items).toHaveLength(2);
 expect(items.map(i=>resolveElement(q,i.elementId!)?.notes).sort()).toEqual(['ORIGINAL','REPLACEMENT']);
});

test('QA13a restoring the same saved deleted element twice is idempotent',()=>{
 const p=new Y.Doc(),doc=parseFountain('INT. ROOM - DAY\n\nObject.'),sid=doc.blocks[0].id;
 const id=createElement(p,'props','Alpha');addManualItem(p,'d',sid,{name:'Alpha',category:'props',elementId:id});
 const saved=collectProduction(p,'d',doc);removeElement(p,id);createElement(p,'props','Alpha');
 replaceProduction(p,'d',doc,saved);const first=readSceneRecords(p,'d')[sid].items;
 replaceProduction(p,'d',doc,saved);expect(readSceneRecords(p,'d')[sid].items).toEqual(first);
});

for(const format of ['json','fdx'] as const) test(`QA13a property recovery followed by ${format} export keeps both records`,()=>{
 fc.assert(fc.property(fc.integer({min:1,max:100000}),fc.boolean(),fc.boolean(),(n,long,removed)=>{
 const p=new Y.Doc(),doc=parseFountain('INT. ROOM - DAY\n\nObject.'),sid=doc.blocks[0].id;
 const name=(long?'X'.repeat(110):'Prop ')+n;
 const original=createElement(p,'props',name);patchElement(p,original,{name,category:'props'},{notes:'ORIGINAL'});
 addManualItem(p,'d',sid,{name,category:'props',elementId:original});
 if(removed)doc.blocks=[];
 const saved=collectProduction(p,'d',doc);removeElement(p,original);
 const replacement=createElement(p,'props',name);patchElement(p,replacement,{name,category:'props'},{notes:'REPLACEMENT'});
 replaceProduction(p,'d',doc,saved);
 addManualItem(p,'d',sid,{name,category:'props',elementId:replacement});
 const portable=withProduction(scriptWithElementNames(p,doc),collectProduction(p,'d',doc));
 const back=format==='json'?parseJson(writeJson(portable)):parseFdx(writeFdx(portable));
 const q=new Y.Doc();restoreProduction(q,'copy',back,takeProduction(back));
 const records=Object.values(readSceneRecords(q,'copy'));expect(records).toHaveLength(1);
 expect(records[0].items.map(i=>resolveElement(q,i.elementId!)?.notes).sort()).toEqual(['ORIGINAL','REPLACEMENT']);
 p.destroy();q.destroy();
 }),{numRuns:Number((globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.FUZZ_RUNS||100)});
});

import {breakdownHistory,breakdownEdit} from './history';
import {renameElement} from './rename';
test('QA13a property undo then redo every sheet and rename step restores exact visible state',()=>{
 fc.assert(fc.property(fc.array(fc.constantFrom('rename','field','add','remove','move','discard','review'),{minLength:1,maxLength:25}),ops=>{
 const p=new Y.Doc(),id=createElement(p,'props','Alpha');
 setSceneNotes(p,'d','s1','First note');setSceneNotes(p,'d','s2','Second note');
 addManualItem(p,'d','s1',{name:'Alpha',category:'props',elementId:id});
 const history=breakdownHistory(p),state=()=>JSON.stringify([readSceneRecords(p,'d'),elementRecordsById(p)]),before=state();
 for(const [i,op] of ops.entries())breakdownEdit(p,()=>{
 if(op==='rename')renameElement(p,[],id,i%2?'Alpha':'Bravo');
 if(op==='field')patchElement(p,id,{name:'Alpha',category:'props'},{notes:'Field '+i});
 if(op==='add')addManualItem(p,'d','s1',{name:'Alpha',category:'props',elementId:id});
 if(op==='remove')removeManualItem(p,'d','s1',id);
 if(op==='move')moveSceneRecord(p,'d','s1','s2');
 if(op==='discard')removeSceneRecord(p,'d','s2');
 if(op==='review')setSceneSnapshot(p,'d','s1',{heading:'INT. ROOM',number:'1',hash:String(i)});
 });
 const after=state();while(history.undoStack.length)history.undo();expect(state()).toBe(before);
 while(history.redoStack.length)history.redo();expect(state()).toBe(after);p.destroy();
 }),{numRuns:Number((globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.FUZZ_RUNS||100)});
});
