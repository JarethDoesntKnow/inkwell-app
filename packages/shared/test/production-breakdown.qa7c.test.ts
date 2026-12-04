import {test,expect} from 'vitest';
import fc from 'fast-check';
import {strToU8,zipSync} from 'fflate';
import * as Y from 'yjs';
import { emptyDoc } from '@inkwell/shared/kernel';
import { importFile, exportText, exportBinary } from '@inkwell/shared/modules/transfer';
import { writeJson } from '@inkwell/shared/modules/transfer';
import { writeCsv } from '@inkwell/shared/modules/pagination';
import { replaceScriptInYdoc, ydocToScript } from '@inkwell/shared/kernel';
import { writeBreakdownHtml } from '@inkwell/shared/modules/breakdown';

test('QA7c scene CSV neutralizes formula scene numbers',()=>{
 const d=emptyDoc();d.meta.sceneNumbers={show:true,locked:true};d.blocks=[{kind:'line',id:'s',type:'scene',sceneNumber:'=1+1',runs:[{text:'INT. ROOM - DAY'}]}];
 expect(writeCsv(d)).toContain("'=1+1");
});

test('QA7c hostile imported fields survive storage and every exporter',()=>{
 fc.assert(fc.property(fc.constantFrom('__proto__','constructor','toString','<img src=x onerror=alert(1)>','\u0000','\r=1+1'),fc.integer({min:0,max:8}),fc.constantFrom(0,-1e300,1e300,1e10,Number.MAX_VALUE), (evil,n,margin)=>{
 const raw=emptyDoc();raw.meta.titlePage={title:evil,authors:evil,contact:evil};raw.meta.tags=[{id:evil,name:evil,category:evil,color:evil,element:true}];
 raw.blocks=[{kind:'line',id:evil,type:'scene',runs:[{text:`INT. ${evil} - DAY`}]},{kind:'line',id:evil,type:'action',runs:[{text:evil,tags:[evil]}],ml:margin,level:n}];
 const d=importFile('hostile.json',strToU8(writeJson(raw)));const y=new Y.Doc();replaceScriptInYdoc(y,d);const back=ydocToScript(y);
 for(const f of ['json','fdx','fountain','html','txt','rtf','csv'] as const)expect(typeof exportText(back,f)).toBe('string');
 expect(exportBinary(back,'docx').length).toBeGreaterThan(0);expect(writeBreakdownHtml(back)).not.toContain('<img');y.destroy();
 }),{numRuns:100});
});

test('QA7c malformed XML archives and deeply nested JSON reject or stay exportable',()=>{
 const nested='['.repeat(3000)+'0'+']'.repeat(3000);
 const cases:[string,Uint8Array][]=[['deep.json',strToU8(`{"format":"inkwell-screenplay","version":1,"document":{"meta":{},"blocks":[],"unused":${nested}}}`)],['broken.fdx',strToU8('<FinalDraft><Content><Paragraph Type="Action"><Text>&xx;</Text>')],['broken.docx',new Uint8Array([80,75,3,4])],['broken.celtx',new Uint8Array([80,75,3,4])],['hostile.docx',zipSync({'word/document.xml':strToU8('<w:document><w:body><w:p><w:r><w:t>&lt;script&gt;</w:t></w:r></w:p></w:body></w:document>')})]];
 for(const [name,bytes] of cases){let d;try{d=importFile(name,bytes);}catch(e){expect(e).toBeInstanceOf(Error);continue;}for(const f of ['json','fdx','fountain','html','txt','rtf','csv'] as const)expect(typeof exportText(d,f)).toBe('string');exportBinary(d,'docx');}
});
