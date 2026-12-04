import {test,expect} from 'vitest';
import * as Y from 'yjs';
import { parseFountain, writeJson, parseJson } from '@inkwell/shared/modules/transfer';
import { createElement, patchElement, collectProduction, withProduction, scriptWithElementNames, takeProduction, restoreProduction, resolveElement } from '@inkwell/shared/modules/breakdown';
import { writeFdx, parseFdx } from '@inkwell/shared/modules/transfer';

for(const format of ['json','fdx'] as const) for(const omitted of [false,true]) test(`QA18a ${format} carries records of tag-only elements omitted=${omitted}`,()=>{
 const p=new Y.Doc(),q=new Y.Doc();
 const script=parseFountain('INT. ROOM - DAY\n\nA lamp.');
 const id=createElement(p,'props','Lamp');
 patchElement(p,id,{name:'Lamp',category:'props'},{name:'Lantern',notes:'ORIGINAL RECORD',source:'Rental house'});
 script.meta.tags=[{id:'t',name:'Lamp',category:'props',element:true,elementId:id,color:'#fff'}];
 const line=script.blocks[1];if(line.kind==='line')line.runs=[{text:'A lamp.',tags:['t']}];
 if(omitted && script.blocks[0].kind==='line')script.blocks[0].omitted=true;
 const saved=withProduction(scriptWithElementNames(p,script),collectProduction(p,'d',script));
 const back=format==='json'?parseJson(writeJson(saved)):parseFdx(writeFdx(saved));
 restoreProduction(q,'copy',back,takeProduction(back));
 expect(resolveElement(q,back.meta.tags![0].elementId!)?.notes).toBe('ORIGINAL RECORD');
 expect(resolveElement(q,back.meta.tags![0].elementId!)?.source).toBe('Rental house');
 p.destroy();q.destroy();
});

import { removeElement, elementResolver, tagRecord } from '@inkwell/shared/modules/breakdown';
test('QA18a a stale tag identity never resolves to a replacement using its old name',()=>{
 const p=new Y.Doc();const original=createElement(p,'props','Alpha');
 const tag={id:'t',name:'Alpha',category:'props',element:true,elementId:original,color:'#fff'};
 removeElement(p,original);
 const replacement=createElement(p,'props','Alpha');
 patchElement(p,replacement,{name:'Alpha',category:'props'},{notes:'REPLACEMENT'});
 expect(tagRecord(elementResolver(p),tag)).toBeUndefined();p.destroy();
});
