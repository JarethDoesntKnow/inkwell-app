import { test, expect } from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import { emptyDoc, type Line } from '@inkwell/shared/kernel';
import { replaceScriptInYdoc, ydocToScript } from '@inkwell/shared/kernel';
import { exportText, exportBinary, importFile } from '@inkwell/shared/modules/transfer';
import { LineLocks } from '../../../apps/server/src/lineLocks.js';

const types = ['scene','action','character','parenthetical','dialogue','transition','shot','centered','note','lyrics','section','synopsis','pagebreak','video','audio','text','custom'];
test('QA14a property legitimate scripts remain byte-identical through guard, updates, wire reload and lock ownership', () => {
  fc.assert(fc.property(fc.string({minLength:1,maxLength:100}), fc.constantFrom('dual' as const,'av' as const,'multi' as const), (text, variant) => {
    const script = emptyDoc();
    script.meta.titlePage = {title:text,authors:'Writer',extra:{Draft:'Second'}};
    script.meta.tags = [{id:'a',name:'Prop',color:'#123456',category:'props',element:true},{id:'b',name:'Other',color:'#ffffff'}];
    script.meta.revisions = {drafts:[{id:'r',name:'Blue',color:'#abcdef',date:'2026-11-15'}],current:'r'};
    script.blocks = types.map((type,i):Line => ({kind:'line',id:'l'+i,type,sceneNumber:'12A',omitted:i===0,ml:0.25,mr:1.5,level:2,color:'#abcdef',lockedBy:i%2?'alice':undefined,revLine:'r:split',revOmit:'r:restored',revType:'r:action|pink:dialogue',runs:[{text,bold:true,italic:true,underline:true,tags:['a','b'],rev:'r'},{text:' struck '+text,del:true,rev:'r'}]}));
    script.blocks.push({kind:'columns',id:'columns',variant,columns:[[ {kind:'line',id:'left',type:'dialogue',runs:[{text}]} ],[{kind:'line',id:'right',type:'dialogue',runs:[{text,underline:true}]}]]});
    const doc = new Y.Doc(); replaceScriptInYdoc(doc,script);
    const locks = new LineLocks(doc);
    const baseline = ydocToScript(doc);
    const unchanged = () => { const bytes = Y.encodeStateAsUpdate(doc); locks.enforce('bob'); expect(Y.encodeStateAsUpdate(doc)).toEqual(bytes); expect(ydocToScript(doc)).toEqual(baseline); };
    unchanged();
    doc.getMap('bookmarks').set('l1',{label:text}); unchanged();
    locks.enforce('alice'); unchanged();
    const fresh = new Y.Doc(); Y.applyUpdate(fresh,Y.encodeStateAsUpdate(doc));
    const bytes = Y.encodeStateAsUpdate(fresh); new LineLocks(fresh).enforce('bob');
    expect(Y.encodeStateAsUpdate(fresh)).toEqual(bytes); expect(ydocToScript(fresh)).toEqual(baseline);
    doc.destroy(); fresh.destroy();
  }), {numRuns:Number(process.env.FUZZ_RUNS || 150)});
});

for (const format of ['fdx','fountain','docx'] as const) test(`QA14a imported ${format} retains all content and metadata through server guard`, () => {
  const source=emptyDoc(); source.meta.titlePage={title:'Café 🚀',authors:'Writer',contact:'writer@example.test'};
  source.blocks=[{kind:'line',id:'scene',type:'scene',runs:[{text:'INT. CAFÉ - DAY'}]},{kind:'line',id:'action',type:'action',runs:[{text:'A naïve 🚀 prop.',bold:true,italic:true,underline:true}]}];
  const input=format==='docx'?exportBinary(source,'docx'):new TextEncoder().encode(exportText(source,format));
  const imported=importFile('Script.'+format,input), doc=new Y.Doc(); replaceScriptInYdoc(doc,imported);
  const before=ydocToScript(doc), bytes=Y.encodeStateAsUpdate(doc); const locks=new LineLocks(doc);
  for(let i=0;i<5;i++)locks.enforce('editor');
  expect(Y.encodeStateAsUpdate(doc)).toEqual(bytes); expect(ydocToScript(doc)).toEqual(before);
  expect(JSON.stringify(before)).toContain('naïve'); expect(JSON.stringify(before)).toContain('🚀');
  doc.destroy();
});
