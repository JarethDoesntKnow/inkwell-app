import {test,expect} from 'vitest';
import * as Y from 'yjs';
import fc from 'fast-check';
import { parseFountain, writeJson, parseJson } from '@inkwell/shared/modules/transfer';
import { sceneIdsInOrder, addManualItem, ensureEntity, collectProduction, withProduction, takeProduction, restoreProduction, readSceneRecords, setSceneNotes, remapBreakdownDocs } from '@inkwell/shared/modules/breakdown';
import { readTags } from '@inkwell/shared/kernel';
import { setTagDef, removeTagDef } from '@inkwell/shared/modules/tagging-filters';

for(const category of ['cast','locations'])test(`QA7a manual-only ${category} records survive portable roundtrip`,()=>{
 const d=parseFountain('INT. ROOM - DAY\n\nQuiet.');const p=new Y.Doc();const sid=sceneIdsInOrder(d)[0];
 addManualItem(p,'doc',sid,{category,name:'Remote'});ensureEntity(p,category,'Remote');
 const map=category==='cast'?'characters':'locations';const key=[...p.getMap(map).keys()][0];
 p.getMap(map).set(key,{id:key,name:'REMOTE',notes:'Must survive',...(category==='cast'?{actor:'Alex'}:{address:'45 Road'})});
 const back=parseJson(writeJson(withProduction(d,collectProduction(p,'doc',d))));const q=new Y.Doc();restoreProduction(q,'new',back,takeProduction(back));
 expect(q.getMap(map).toJSON()).toEqual(p.getMap(map).toJSON());
});

test('QA7a legacy note migrates and clears without resurrection',()=>{
 const p=new Y.Doc();p.getMap('breakdown').set('doc|scene|n','Legacy continuity');
 expect(readSceneRecords(p,'doc').scene.notes).toBe('Legacy continuity');
 setSceneNotes(p,'doc','scene','Legacy continuity plus edit');
 expect(readSceneRecords(p,'doc').scene.notes).toBe('Legacy continuity plus edit');
 setSceneNotes(p,'doc','scene','');expect(readSceneRecords(p,'doc').scene?.notes||'').toBe('');
});
test('QA7a legacy tags migrate, update and delete without reappearing',()=>{
 const p=new Y.Doc();p.getMap('meta').set('tags',[{id:'a',name:'Old',color:'#ffffff'},{id:'b',name:'Keep',color:'#ffffff'}]);
 setTagDef(p,{id:'a',name:'New',color:'#ffffff'});removeTagDef(p,'b');
 expect(readTags(p).map(t=>t.name)).toEqual(['New']);expect(p.getMap('meta').has('tags')).toBe(false);
});
test('QA7a property duplicate remapping keeps arbitrary ids and both scripts notes',()=>{
 fc.assert(fc.property(fc.string({minLength:1,maxLength:30}),fc.string({minLength:1,maxLength:30}),(id,scene)=>{
 const p=new Y.Doc();setSceneNotes(p,id,scene,'First');setSceneNotes(p,id+'|other',scene,'Second');
 remapBreakdownDocs(p,new Map([[id,'copy:'+id],[id+'|other','copy:'+id+'|other']]));
 expect(readSceneRecords(p,'copy:'+id)[scene].notes).toBe('First');expect(readSceneRecords(p,'copy:'+id+'|other')[scene].notes).toBe('Second');
 }),{numRuns:500});
});

test('QA7a property manual entity fields travel even with no matching spoken or tagged name',()=>{
 fc.assert(fc.property(fc.constantFrom('cast','locations'),fc.stringMatching(/^[A-Z]{3,12}$/),(category,name)=>{
 const d=parseFountain('INT. ROOM - DAY\n\nQuiet.');const p=new Y.Doc();addManualItem(p,'doc',sceneIdsInOrder(d)[0],{category,name});ensureEntity(p,category,name);
 const map=category==='cast'?'characters':'locations';const production=collectProduction(p,'doc',d);
 expect(production?.[map]?.some(r=>r.name===name)).toBe(true);
 }),{numRuns:150});
});
