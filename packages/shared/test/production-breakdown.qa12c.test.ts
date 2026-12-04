import {test,expect} from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import {LineLocks} from '../../../apps/server/src/lineLocks.js';
import { emptyDoc } from '@inkwell/shared/kernel';
import { replaceScriptInYdoc, ydocToScript } from '@inkwell/shared/kernel';
import { readElementRecords, resolveElement, scriptWithElementNames, readSceneRecords, computeBreakdown, writeBreakdownHtml, collectProduction, restoreProduction, readProduction, withProduction } from '@inkwell/shared/modules/breakdown';
import { exportText, importFile } from '@inkwell/shared/modules/transfer';
import { writeDocx } from '@inkwell/shared/modules/transfer';
const runs=Number(process.env.FUZZ_RUNS||250);
test('QA12c new identity maps and malformed writer keys remain safe through portable readers',async()=>{
 await fc.assert(fc.asyncProperty(fc.jsonValue(),fc.string({maxLength:60}),async(value,key)=>{
 const p=new Y.Doc(),s=new Y.Doc();replaceScriptInYdoc(s,emptyDoc());
 p.getMap('elements').set('props:original',{name:'Original',category:'props'});
 for(const map of ['elementAllocations','elementOrigins','elementFormerNames','removedSceneOrigins','elementAliases'])for(const k of ['props:original','constructor','__proto__',key])p.getMap(map).set(k,value);
 for(const field of ['name','notes','status','department','source'])for(const k of [key,'props:original','__proto__'])p.getMap('elementFields').set(`${k}|${field}|${key}`,value);
 const doc=scriptWithElementNames(p,ydocToScript(s));readElementRecords(p);readSceneRecords(p,'d');resolveElement(p,key);computeBreakdown(doc);writeBreakdownHtml(doc,readElementRecords(p));
 const portable=collectProduction(p,'d',doc);const target=new Y.Doc();restoreProduction(target,'copy',doc,readProduction(portable));
 for(const format of ['json','fdx','html','rtf','txt','csv','fountain'] as const)expect(typeof exportText(withProduction(doc,portable),format)).toBe('string');await writeDocx(doc);
 p.destroy();s.destroy();target.destroy();
 }),{numRuns:runs});
});
test('QA12c hostile portable identities origins former names JSON and FDX do not break exports',async()=>{
 await fc.assert(fc.asyncProperty(fc.jsonValue(),async value=>{
 const base=emptyDoc();base.meta.production={version:1,scenes:[],elements:{'props:original':{name:'Original',category:'props',id:value,origin:value}},formerNames:[{id:value,key:value,t:value}]} as any;
 for(const format of ['json','fdx'] as const){const encoded=exportText(base,format);const doc=await importFile(`hostile.${format}`,new TextEncoder().encode(encoded));const p=new Y.Doc();restoreProduction(p,'d',doc,readProduction(doc.meta.production));for(const f of ['json','fdx','html','rtf','txt','csv','fountain'] as const)expect(typeof exportText(doc,f)).toBe('string');await writeDocx(doc);p.destroy();}
 }),{numRuns:runs});
});
test('QA12c hostile nested XML attributes cannot crash line lock snapshots',()=>{
 fc.assert(fc.property(fc.jsonValue(),value=>{
 const d=new Y.Doc();const line=new Y.XmlElement('line');line.setAttribute('id','protected');line.setAttribute('lockedBy','alice');line.insert(0,[new Y.XmlText('Protected')]);d.getXmlFragment('prosemirror').insert(0,[line]);const locks=new LineLocks(d);
 const child=new Y.XmlElement('span');child.setAttribute('bad',value as any);line.insert(0,[child]);expect(()=>locks.enforce('bob')).not.toThrow();expect(line.toString()).toContain('Protected');d.destroy();
 }),{numRuns:runs,examples:[[{toString:null}]]});
});
