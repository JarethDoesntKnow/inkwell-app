// builder: stable identities keep raw tags and record keys unchanged; resolve display names through project records.
import { createElement, scriptWithElementNames, readElementRecords } from '@inkwell/shared/modules/breakdown';
import { ydocToScript } from '@inkwell/shared/kernel';
import {test,expect} from 'vitest';
import * as Y from 'yjs';
import fc from 'fast-check';
import { parseFountain, writeJson, parseJson } from '@inkwell/shared/modules/transfer';
import { sceneIdsInOrder, setSceneNotes, addManualItem, collectProduction, withProduction, takeProduction, restoreProduction, readSceneRecords, sceneChanges, ensureEntity } from '@inkwell/shared/modules/breakdown';
import { writeFdx, parseFdx } from '@inkwell/shared/modules/transfer';
import { lineText, type Line } from '@inkwell/shared/kernel';

test('QA6a element record notes round trip without truncation',()=>{
 const d=parseFountain('INT. ROOM - DAY\n\nLamp.'); const y=new Y.Doc();
 addManualItem(y,'doc',sceneIdsInOrder(d)[0],{category:'props',name:'Lamp'});
 y.getMap('elements').set('props:lamp',{name:'Lamp',category:'props',notes:'N'.repeat(900)});
 const back=parseJson(writeJson(withProduction(d,collectProduction(y,'doc',d))));
 const p=takeProduction(back);const target=new Y.Doc();restoreProduction(target,'new',back,p);
 expect(readElementRecords(target)['props:lamp']).toEqual(y.getMap('elements').get('props:lamp'));
});

test('QA6a character and location records travel with used entities',()=>{
 const d=parseFountain('INT. ROOM - DAY\n\nALICE\nHello.');const y=new Y.Doc();
 ensureEntity(y,'cast','ALICE');ensureEntity(y,'locations','ROOM');
 y.getMap('characters').set('auto-character:ALICE',{id:'auto-character:ALICE',name:'ALICE',notes:'Cast continuity',actor:'Actor A'});
 y.getMap('locations').set('auto-location:ROOM',{id:'auto-location:ROOM',name:'ROOM',notes:'Location continuity',address:'123 Main Street'});
 const back=parseJson(writeJson(withProduction(d,collectProduction(y,'doc',d))));const target=new Y.Doc();restoreProduction(target,'new',back,takeProduction(back));
 expect(target.getMap('characters').toJSON()).toEqual(y.getMap('characters').toJSON());
 expect(target.getMap('locations').toJSON()).toEqual(y.getMap('locations').toJSON());
});

test('QA6a never reviewed deleted scene is not flagged',()=>{expect(sceneChanges(undefined,undefined)).toEqual([]);});

test('QA6a property: repeated imports preserve all bounded sheet notes and isolate another script',()=>{
 fc.assert(fc.property(fc.string({minLength:1,maxLength:300}),fc.string({minLength:1,maxLength:40}), (notes,id)=>{
 const d=parseFountain('INT. ROOM - DAY\n\nLamp.');const sid=sceneIdsInOrder(d)[0];const y=new Y.Doc();setSceneNotes(y,id,sid,notes);setSceneNotes(y,id+'|other',sid,'other');
 const back=parseJson(writeJson(withProduction(d,collectProduction(y,id,d))));const p=takeProduction(back);restoreProduction(y,'target',back,p);restoreProduction(y,'target',back,p);
 expect(readSceneRecords(y,id+'|other')[sid].notes).toBe('other');
 if(notes.trim())expect(readSceneRecords(y,'target')[sid].notes).toBe(notes);
 }),{numRuns:300});
});

test('QA6a FDX preserves omitted heading for restoration',()=>{
 const d=parseFountain('INT. SECRET ROOM - NIGHT\n\nLamp.');const head=d.blocks.find(b=>b.kind==='line'&&b.type==='scene') as Line;head.omitted=true;
 const back=parseFdx(writeFdx(d));const restored=back.blocks.find(b=>b.kind==='line'&&b.type==='scene') as Line;
 restored.omitted=false;expect(lineText(restored)).toBe('INT. SECRET ROOM - NIGHT');
});
