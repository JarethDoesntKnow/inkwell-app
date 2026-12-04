import {test,expect} from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import { emptyDoc } from '@inkwell/shared/kernel';
import { replaceScriptInYdoc, ydocToScript } from '@inkwell/shared/kernel';
import { readSceneRecords, readElementRecords, computeBreakdown, writeBreakdownHtml } from '@inkwell/shared/modules/breakdown';
import { exportText } from '@inkwell/shared/modules/transfer';
import { writeDocx } from '@inkwell/shared/modules/transfer';

test('QA9c integrated Yjs values in every live map and meta remain safe',()=>{
 fc.assert(fc.property(fc.constantFrom('map','array','text','xml'),kind=>{
 const value=()=>kind==='map'?new Y.Map([['name','hostile']]):kind==='array'?new Y.Array():kind==='text'?new Y.Text('hostile'):new Y.XmlElement('script');
 const s=new Y.Doc(),p=new Y.Doc();replaceScriptInYdoc(s,emptyDoc());
 for(const k of ['tag:x','alias:props:a','titlePage','sceneNumbers','formatOverrides','revisions','customTypes','tags'])s.getMap('meta').set(k,value());
 for(const m of ['elements','elementFields','elementAliases','characters','locations','breakdown'])for(const k of ['props:a','props:a|notes','d|s|n','d|s|s','d|s|i|props:a'])p.getMap(m).set(k,value());
 const doc=ydocToScript(s);readSceneRecords(p,'d');const records=readElementRecords(p);computeBreakdown(doc);writeBreakdownHtml(doc,records);
 for(const f of ['fountain','fdx','html','txt','rtf','json','csv'] as const)exportText(doc,f);writeDocx(doc);p.destroy();s.destroy();
 }),{numRuns:40});
});
