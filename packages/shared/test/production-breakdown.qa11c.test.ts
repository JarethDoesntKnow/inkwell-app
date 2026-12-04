import {test,expect} from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import {LineLocks} from '../../../apps/server/src/lineLocks.js';
import { emptyDoc } from '@inkwell/shared/kernel';
import { replaceScriptInYdoc, ydocToScript } from '@inkwell/shared/kernel';
import { readElementRecords, resolveElement, scriptWithElementNames, readSceneRecords, computeBreakdown, writeBreakdownHtml } from '@inkwell/shared/modules/breakdown';
import { exportText } from '@inkwell/shared/modules/transfer';
import { writeDocx } from '@inkwell/shared/modules/transfer';

test('QA11c hostile identity claims and writer values are safe through every reader and export',async()=>{
 await fc.assert(fc.asyncProperty(fc.jsonValue(),async value=>{
 const p=new Y.Doc(),s=new Y.Doc();replaceScriptInYdoc(s,emptyDoc());
 p.getMap('elements').set('props:original',{name:'Original',category:'props'});
 for(const key of ['claim','constructor','__proto__','props:former'])p.getMap('elementFormerNames').set(key,value);
 for(const field of ['name','notes','status','department','source'])for(const id of ['props:original','constructor','__proto__','props:old|notes'])p.getMap('elementFields').set(`${id}|${field}|42`,value);
 for(const key of ['tag:x','alias:props:old\u0001props:original','titlePage','formatOverrides'])s.getMap('meta').set(key,value);
 p.getMap('elementAliases').set('props:old\u0001props:original',value);
 const doc=scriptWithElementNames(p,ydocToScript(s));const records=readElementRecords(p);readSceneRecords(p,'d');
 for(const key of ['props:former','constructor','__proto__','props:original'])resolveElement(p,key);
 computeBreakdown(doc);writeBreakdownHtml(doc,records);
 for(const format of ['json','fdx','fountain','html','txt','rtf','csv'] as const)expect(typeof exportText(doc,format)).toBe('string');await writeDocx(doc);
 p.destroy();s.destroy();
 }),{numRuns:Number(process.env.FUZZ_RUNS||250)});
});

test('QA11c hostile locked-line attribute values cannot crash enforcement',()=>{
 fc.assert(fc.property(fc.jsonValue(),value=>{
 const d=new Y.Doc();const line=new Y.XmlElement('line');line.setAttribute('id','protected');line.setAttribute('lockedBy','alice');line.insert(0,[new Y.XmlText('Protected')]);d.getXmlFragment('prosemirror').insert(0,[line]);const locks=new LineLocks(d);
 line.setAttribute('align',value as any);expect(()=>locks.enforce('bob')).not.toThrow();expect(line.getAttribute('align')).toBeUndefined();expect(line.toString()).toContain('Protected');d.destroy();
 }),{numRuns:Number(process.env.FUZZ_RUNS||1000)});
});
