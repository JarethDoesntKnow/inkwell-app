import { test, expect } from 'vitest';
import * as Y from 'yjs';
import { createElement, patchElement, scriptWithElementNames, collectProduction, withProduction, restoreProduction, takeProduction, computeBreakdown, addManualItem, readSceneRecords, removeElement, resolveElement, remapBreakdownDocs, setSceneNotes } from '@inkwell/shared/modules/breakdown';
import { parseFountain, writeJson, parseJson } from '@inkwell/shared/modules/transfer';
import { writeFdx, parseFdx } from '@inkwell/shared/modules/transfer';
import fc from 'fast-check';
import { renameElement } from './rename';

for (const format of ['json', 'fdx'] as const) test(`QA11a ${format} reused creation name preserves tagged occurrence attribution`, () => {
 const p = new Y.Doc();
 const original = createElement(p, 'props', 'Alpha');
 patchElement(p, original, {name:'Alpha',category:'props'}, {notes:'ORIGINAL'});
 renameElement(p, [], original, 'Bravo');
 const reused = createElement(p, 'props', 'Alpha');
 patchElement(p, reused, {name:'Alpha',category:'props'}, {notes:'NEW'});
 const doc = parseFountain('INT. ROOM - DAY\n\nOriginal and replacement.');
 doc.meta.tags = [{id:'original',name:'Alpha',elementId:original,category:'props',element:true,color:''}, {id:'replacement',name:'Alpha',elementId:reused,category:'props',element:true,color:''}];
 const action = doc.blocks[1] as any;
 action.runs = [{text:'Original',tags:['original']},{text:' replacement',tags:['replacement']}];
 const displayed = scriptWithElementNames(p,doc);
 expect(displayed.meta.tags!.map(t=>t.name)).toEqual(['Bravo','Alpha']);
 const file = (format === 'json' ? writeJson : writeFdx)(withProduction(displayed,collectProduction(p,'d',doc)));
 const back = (format === 'json' ? parseJson : parseFdx)(file);
 const target = new Y.Doc(); restoreProduction(target,'copy',back,takeProduction(back));
 expect(scriptWithElementNames(target,back).meta.tags!.map(t=>t.name)).toEqual(['Bravo','Alpha']);
 expect(computeBreakdown(scriptWithElementNames(target,back)).elements).toHaveLength(2);
});

test('QA11a deleting a renamed original preserves reused-name fields', () => {
 const p = new Y.Doc(), original = createElement(p,'props','Alpha');
 renameElement(p,[],original,'Bravo');
 const reused = createElement(p,'props','Alpha');
 patchElement(p,reused,{name:'Alpha',category:'props'},{notes:'NEW FIELDS'});
 removeElement(p,original);
 expect(resolveElement(p,reused)?.notes).toBe('NEW FIELDS');
});

test('QA11a duplicated imported orphan retains original scene identity', () => {
 const p = new Y.Doc(); const doc=parseFountain('INT. ROOM - DAY\n\nQuiet.');
 const origin=doc.blocks[0].id;
 restoreProduction(p,'old',doc,{version:1,scenes:[],removed:[{sceneId:origin,notes:'keep'}]});
 expect(collectProduction(p,'old',doc)?.removed?.[0].sceneId).toBe(origin);
 const saved=collectProduction(p,'old',doc);
 remapBreakdownDocs(p,new Map([['old','new']]));
 expect.soft(collectProduction(p,'new',doc)?.removed?.[0].sceneId).toBe(origin);
 restoreProduction(p,'new',doc,saved);
 expect(collectProduction(p,'new',doc)?.removed).toHaveLength(1);
});

test('QA11a stale legacy name-only addition follows a former name after rename', () => {
 const p=new Y.Doc(); const id=createElement(p,'props','Alpha');
 const offline=new Y.Doc();Y.applyUpdate(offline,Y.encodeStateAsUpdate(p));
 renameElement(p,[],id,'Bravo');
 addManualItem(offline,'d','scene',{name:'Alpha',category:'props'});
 Y.applyUpdate(p,Y.encodeStateAsUpdate(offline));
 expect(readSceneRecords(p,'d').scene.items.map(i=>i.name)).toEqual(['Bravo']);
});

 test('QA11a property portable tags keep renamed identities after creation-name reuse',()=>{
 fc.assert(fc.property(fc.integer({min:1,max:100000}),n=>{
 const p=new Y.Doc();const name='Original '+n, renamed='Renamed '+n;
 const id=createElement(p,'props',name);renameElement(p,[],id,renamed);
 const reused=createElement(p,'props',name);
 const doc=parseFountain('INT. ROOM - DAY\n\nAn object.');
 doc.meta.tags=[{id:'tag',name,elementId:id,category:'props',element:true,color:''}];
 (doc.blocks[1] as any).runs=[{text:'object',tags:['tag']}];
 addManualItem(p,'d',doc.blocks[0].id,{name,category:'props',elementId:reused});
 const back=parseJson(writeJson(withProduction(scriptWithElementNames(p,doc),collectProduction(p,'d',doc))));
 const q=new Y.Doc();restoreProduction(q,'copy',back,takeProduction(back));
 expect(scriptWithElementNames(q,back).meta.tags![0].name).toBe(renamed);
 }),{numRuns:100});
 });
