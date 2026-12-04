import { test, expect } from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import { validateDocument, DocValidator, type DocKind } from '../../../apps/server/src/docValidators.js';
import { collectCarried, extractCarried, restoreCarried } from '@inkwell/shared/kernel';
import { parseFountain, writeJson } from '@inkwell/shared/modules/transfer';
import { createElement, patchElement, addManualItem, setSceneNotes, removeElement, readSceneRecords, resolveElement } from '@inkwell/shared/modules/breakdown';
import { importFile, writeFdx } from '@inkwell/shared/modules/transfer';

for (const kind of ['project','notes','mindmap','comments','chat','script'] as DocKind[]) test(`QA15a ${kind} legitimate content stays byte-identical on validation, live updates and wire reload`, () => {
 fc.assert(fc.property(fc.string({maxLength:300}), text => {
  const doc = new Y.Doc();
  const message = {id:'msg',author:'writer',authorName:'Writer',text,ts:123,mentions:['other']};
  if(kind==='project') { doc.getMap('elements').set('props:lamp',{name:'Lamp',category:'props',notes:text});doc.getText('bdnote:doc|scene').insert(0,text); }
  if(kind==='notes') doc.getText('md').insert(0,text);
  if(kind==='chat') doc.getArray('messages').push([message]);
  if(kind==='comments') doc.getMap('threads').set('thread',{id:'thread',lineId:'scene',quote:text,resolved:false,messages:[message]});
  if(kind==='mindmap') {doc.getMap('mind').set('nodes',{root:{id:'root',text,x:1.5,y:-20,color:'#123456'}});doc.getMap('mind').set('edges',{e:{from:'root',to:'root'}});}
  if(kind==='script') { const line=new Y.XmlElement('line');line.setAttribute('id','line');line.setAttribute('type','action');line.insert(0,[new Y.XmlText(text)]);doc.getXmlFragment('prosemirror').insert(0,[line]);}
  const before=Y.encodeStateAsUpdate(doc);validateDocument(doc,kind);expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
  const validator=new DocValidator(doc,kind);doc.getMap('bookmarks').set('scene',{label:text});const live=Y.encodeStateAsUpdate(doc);validator.run();expect(Y.encodeStateAsUpdate(doc)).toEqual(live);
  const fresh=new Y.Doc();Y.applyUpdate(fresh,live);const bytes=Y.encodeStateAsUpdate(fresh);validateDocument(fresh,kind);expect(Y.encodeStateAsUpdate(fresh)).toEqual(bytes);
  doc.destroy();fresh.destroy();
 }),{numRuns:Number(process.env.FUZZ_RUNS||100)});
});

for(const format of ['json','fdx'] as const) test(`QA15a registered ${format} adapters recover deleted identities and remain idempotent across scripts`,()=>{
 fc.assert(fc.property(fc.integer({min:1,max:8}),count=>{
  const project=new Y.Doc();let script=parseFountain('INT. ROOM - DAY\n\nA lamp.');const sid=script.blocks[0].id;
  const original=createElement(project,'props','Lamp');patchElement(project,original,{name:'Lamp',category:'props'},{notes:'ORIGINAL'});
  addManualItem(project,'one',sid,{name:'Lamp',category:'props',elementId:original});setSceneNotes(project,'one',sid,'ONE');setSceneNotes(project,'two',sid,'TWO');
  const saved=collectCarried({project,docId:'one',script},true);const bytes=new TextEncoder().encode(format==='json'?writeJson(saved):writeFdx(saved));
  removeElement(project,original);const replacement=createElement(project,'props','Lamp');patchElement(project,replacement,{name:'Lamp',category:'props'},{notes:'REPLACEMENT'});
  let recovered:string|undefined;
  for(let n=0;n<count;n++) {
   script=importFile('saved.'+format,bytes);restoreCarried({project,docId:'one',script},extractCarried(script),'replace');
   const items=readSceneRecords(project,'one')[script.blocks[0].id].items;expect(items).toHaveLength(1);expect(items[0].elementId).not.toBe(replacement);
   expect(resolveElement(project,items[0].elementId!)?.notes).toBe('ORIGINAL');
   if(recovered)expect(items[0].elementId).toBe(recovered);recovered=items[0].elementId;
   expect(readSceneRecords(project,'two')[sid].notes).toBe('TWO');
  }
  project.destroy();
 }),{numRuns:Number(process.env.FUZZ_RUNS||50)});
});

import { vi } from 'vitest';
import { ELEMENT_FIELDS_MAP } from '@inkwell/shared/modules/breakdown';
test('QA15a an observed stamp at the accepted future boundary must not defeat a later honest edit',()=>{
 const clock=vi.spyOn(Date,'now').mockReturnValue(1_800_000_000_000);
 const project=new Y.Doc();
 try {
  const id=createElement(project,'props','Lamp');
  project.getMap(ELEMENT_FIELDS_MAP).set(`${id}|source|999`,{v:'old',t:Date.now()+86_400_000});
  expect(resolveElement(project,id)?.source).toBe('old');
  patchElement(project,id,{name:'Lamp',category:'props'},{source:'new'});
  expect(resolveElement(project,id)?.source).toBe('new');
 } finally {clock.mockRestore();project.destroy();}
});
test('QA15a property rejected future stamps never revive and overwrite honest field edits',()=>{
 fc.assert(fc.property(fc.integer({min:2,max:30}), days => {
 let now=1_800_000_000_000;const clock=vi.spyOn(Date,'now').mockImplementation(()=>now);const project=new Y.Doc();
 try {
  const id=createElement(project,'props','Lamp');
  project.getMap(ELEMENT_FIELDS_MAP).set(`${id}|source|999`,{v:'stale hostile',t:now+days*86_400_000});
  patchElement(project,id,{name:'Lamp',category:'props'},{source:'honest saved value'});
  expect(resolveElement(project,id)?.source).toBe('honest saved value');
  now+=(days-1)*86_400_000+1;
  expect(resolveElement(project,id)?.source).toBe('honest saved value');
 } finally {clock.mockRestore();project.destroy();}
 }), {numRuns:Number(process.env.FUZZ_RUNS||100)});
});
