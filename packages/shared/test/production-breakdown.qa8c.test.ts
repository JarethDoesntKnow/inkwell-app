import {test,expect} from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import { emptyDoc } from '@inkwell/shared/kernel';
import { replaceScriptInYdoc, ydocToScript } from '@inkwell/shared/kernel';
import { computeBreakdown, writeBreakdownHtml, readElementRecords, elementKey, readSceneRecords, resolveAlias } from '@inkwell/shared/modules/breakdown';
import { exportText } from '@inkwell/shared/modules/transfer';

test('QA8c socket tag categories of arbitrary JSON types never crash breakdown',()=>{
 fc.assert(fc.property(fc.constantFrom({},[],42,true),category=>{
 const y=new Y.Doc();const d=emptyDoc();d.blocks=[{kind:'line',id:'s',type:'scene',runs:[{text:'INT. ROOM - DAY'}]},{kind:'line',id:'a',type:'action',runs:[{text:'Umbrella',tags:['x']}]}];replaceScriptInYdoc(y,d);
 y.getMap('meta').set('tag:x',{id:'x',name:'Umbrella',element:true,category});
 try{const script=ydocToScript(y);expect(()=>computeBreakdown(script)).not.toThrow();for(const f of ['fdx','html','csv'] as const)expect(()=>exportText(script,f)).not.toThrow();}finally{y.destroy();}
 }),{numRuns:20});
});

test('QA8c socket element record non-string notes never crash print',()=>{
 const y=new Y.Doc();const d=emptyDoc();d.meta.tags=[{id:'x',name:'Umbrella',element:true,category:'props',color:'#fff'}];d.blocks=[{kind:'line',id:'s',type:'scene',runs:[{text:'INT. ROOM - DAY'}]},{kind:'line',id:'a',type:'action',runs:[{text:'Umbrella',tags:['x']}]}];
 y.getMap('elements').set(elementKey('props','Umbrella'),{name:'Umbrella',category:'props',notes:{text:'not a string'}});
 expect(()=>writeBreakdownHtml(d,readElementRecords(y))).not.toThrow();y.destroy();
});

test('QA8c malformed note markers odd field keys and alias cycles are safe',()=>{
 const y=new Y.Doc();for(const v of [null,42,{},[],true]){y.getMap('breakdown').set('d|s|n',v);expect(()=>readSceneRecords(y,'d')).not.toThrow();}
 for(const key of ['__proto__','constructor','|notes','a|__proto__','a|b|notes'])y.getMap('elementFields').set(key,{bad:true});expect(()=>readElementRecords(y)).not.toThrow();
 const a=new Map<string,unknown>([['props:a',{category:'props',name:'B'}],['props:b',{category:'props',name:'A'}]]);expect(()=>resolveAlias(a,'props:a')).not.toThrow();y.destroy();
});
