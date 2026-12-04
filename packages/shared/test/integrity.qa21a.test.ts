import {test,expect,vi} from 'vitest';
import * as Y from 'yjs';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { writeFdx, importFile, exportText } from '@inkwell/shared/modules/transfer';
import { collectProduction, withProduction, takeProduction, restoreProduction, replaceProduction, setSceneNotes, setSceneSnapshot, readSceneRecords, addManualItem, createElement, patchElement, resolveElement, elementRecordsById, ELEMENT_FIELDS_MAP, remapBreakdownDocs, elementResolver, elementKey } from '@inkwell/shared/modules/breakdown';

const enc=new TextEncoder();
const sceneOf=(s:any)=>s.blocks.find((b:any)=>b.type==='scene').id;
const notesOf=(p:Y.Doc,s:any)=>readSceneRecords(p,'script')[sceneOf(s)]?.notes;

// B2/B55: re-importing an FDX export must not overwrite notes or review state the target already has
test('QA21a FDX re-import keeps notes edited after the first import',()=>{
 const project=new Y.Doc();const original=parseFountain('INT. ROOM - DAY\n\nA prop.');
 setSceneNotes(project,'script',sceneOf(original),'FILE NOTE');
 const saved=writeFdx(withProduction(original,collectProduction(project,'script',original)));
 let script=importFile('a.fdx',enc.encode(saved));restoreProduction(project,'script',script,takeProduction(script));
 expect(notesOf(project,script)).toBe('FILE NOTE');
 setSceneNotes(project,'script',sceneOf(script),'USER EDIT AFTER IMPORT');
 script=importFile('a.fdx',enc.encode(saved));restoreProduction(project,'script',script,takeProduction(script));
 expect(notesOf(project,script)).toContain('USER EDIT AFTER IMPORT');
});

test('QA21a FDX re-import keeps a review made after the first import',()=>{
 const project=new Y.Doc();const original=parseFountain('INT. ROOM - DAY\n\nA prop.');
 setSceneNotes(project,'script',sceneOf(original),'N');
 setSceneSnapshot(project,'script',sceneOf(original),{number:'1',heading:'OLD HEADING',hash:'old'});
 const saved=writeFdx(withProduction(original,collectProduction(project,'script',original)));
 let script=importFile('a.fdx',enc.encode(saved));restoreProduction(project,'script',script,takeProduction(script));
 setSceneSnapshot(project,'script',sceneOf(script),{number:'1',heading:'NEW REVIEW',hash:'new'});
 script=importFile('a.fdx',enc.encode(saved));restoreProduction(project,'script',script,takeProduction(script));
 expect(readSceneRecords(project,'script')[sceneOf(script)]?.snapshot?.heading).toBe('NEW REVIEW');
});

test('QA21a control: JSON re-import keeps notes edited after the first import',()=>{
 const project=new Y.Doc();const original=parseFountain('INT. ROOM - DAY\n\nA prop.');
 setSceneNotes(project,'script',sceneOf(original),'FILE NOTE');
 const saved=exportText(withProduction(original,collectProduction(project,'script',original)),'json');
 let script=importFile('a.json',enc.encode(saved));restoreProduction(project,'script',script,takeProduction(script));
 setSceneNotes(project,'script',sceneOf(script),'USER EDIT AFTER IMPORT');
 script=importFile('a.json',enc.encode(saved));restoreProduction(project,'script',script,takeProduction(script));
 expect(notesOf(project,script)).toContain('USER EDIT AFTER IMPORT');
});

// B69 + local clock: the size of each field write must not grow with the number of earlier edits
test('QA21a repeated edits of one field keep each write bounded',()=>{
 const project=new Y.Doc();const id=createElement(project,'props','Lamp');
 const sizes:number[]=[];let now=1700000000000;
 const spy=vi.spyOn(Date,'now').mockImplementation(()=>now);
 try{
  for(let i=0;i<400;i++){
   now+=1000;const sv=Y.encodeStateVector(project);
   patchElement(project,id,{name:'Lamp',category:'props'},{notes:'n'+i});
   sizes.push(Y.encodeStateAsUpdate(project,sv).length);
  }
 }finally{spy.mockRestore();}
 expect(resolveElement(project,id)?.notes).toBe('n399');
 const entry=[...project.getMap<any>(ELEMENT_FIELDS_MAP).values()].find(v=>v.v==='n399');
 console.log('QA21a field write bytes first/last', sizes[0], sizes[sizes.length-1], 'seen', Object.keys(entry.seen).length, // builder: field writes now record per-key high-water marks (`seen`) instead of an `ancestors` list
 'state', Y.encodeStateAsUpdate(project).length);
 expect(sizes[sizes.length-1]).toBeLessThan(sizes[0]*20);
});

// B44/B64 local backup restore after the sheet was re-reviewed and noted
test('QA21a local restore brings back items, notes and review exactly',()=>{
 const project=new Y.Doc();const script=parseFountain('INT. ROOM - DAY\n\nA prop.\n\nEXT. YARD - NIGHT\n\nRain.');
 const [a,b]=script.blocks.filter((x:any)=>x.type==='scene').map((x:any)=>x.id);
 const lamp=createElement(project,'props','Lamp');
 addManualItem(project,'script',a,{name:'Lamp',category:'props',elementId:lamp});
 setSceneNotes(project,'script',a,'A NOTES');setSceneSnapshot(project,'script',b,{number:'2',heading:'EXT. YARD - NIGHT',hash:'h'});
 const backup=JSON.parse(JSON.stringify(collectProduction(project,'script',script)));
 setSceneNotes(project,'script',a,'changed');setSceneNotes(project,'script',b,'new b');setSceneSnapshot(project,'script',b,null);
 patchElement(project,lamp,{name:'Lamp',category:'props'},{name:'Lantern'});
 createElement(project,'props','Lamp');
 replaceProduction(project,'script',script,backup);
 const recs=readSceneRecords(project,'script');
 expect(recs[a].notes).toBe('A NOTES');expect(recs[b].notes).toBe('');expect(recs[b].snapshot?.hash).toBe('h');
 expect(recs[a].items.map(i=>i.elementId)).toEqual([lamp]);
 expect(elementRecordsById(project)[lamp].name).toBe('Lantern');
});

// B41/B55: a duplicated project must behave like the original when the same FDX is imported again
test('QA21a FDX re-import into a duplicated project leaves the same sheets as in the original project',()=>{
 const run=(duplicate:boolean)=>{
  const project=new Y.Doc();const original=parseFountain('INT. ROOM - DAY\n\nA prop.');
  setSceneNotes(project,'script',sceneOf(original),'FILE NOTE');
  addManualItem(project,'script',sceneOf(original),{name:'Rain machine',category:'sfx'});
  const saved=writeFdx(withProduction(original,collectProduction(project,'script',original)));
  let script=importFile('a.fdx',enc.encode(saved));restoreProduction(project,'script',script,takeProduction(script));
  let doc='script';
  if(duplicate){remapBreakdownDocs(project,new Map([['script','copy']]));doc='copy';}
  script=importFile('a.fdx',enc.encode(saved));restoreProduction(project,doc,script,takeProduction(script));
  const p=collectProduction(project,doc,script)!;
  return {live:p.scenes.length,removed:p.removed?.length||0};
 };
 expect(run(true)).toEqual(run(false));
});

// B30/B36: forwards are followed however long the chain, even when two renames land on the same clock reading
test('QA21a two renames in the same millisecond keep the first former name',()=>{
 const project=new Y.Doc();const id=createElement(project,'props','Alpha');
 const spy=vi.spyOn(Date,'now').mockReturnValue(1700000000000);
 try{
  patchElement(project,id,{name:'Alpha',category:'props'},{name:'Beta'});
  patchElement(project,id,{name:'Beta',category:'props'},{name:'Gamma'});
 }finally{spy.mockRestore();}
 const res=elementResolver(project);
 expect(res.all[id].name).toBe('Gamma');
 expect(res.byName(elementKey('props','Beta'))?.id).toBe(id);
 expect(res.byName(elementKey('props','Alpha'))?.id).toBe(id);
});

// the same after the clock steps back (NTP) to a reading an earlier rename used
test('QA21a a rename after the clock steps back keeps the earlier former name',()=>{
 const project=new Y.Doc();const id=createElement(project,'props','Alpha');
 let now=1700000005000;const spy=vi.spyOn(Date,'now').mockImplementation(()=>now);
 try{
  patchElement(project,id,{name:'Alpha',category:'props'},{name:'Beta'});
  now=1700000009000;patchElement(project,id,{name:'Beta',category:'props'},{name:'Gamma'});
  now=1700000005000;patchElement(project,id,{name:'Gamma',category:'props'},{name:'Delta'});
 }finally{spy.mockRestore();}
 const res=elementResolver(project);
 expect(res.all[id].name).toBe('Delta');
 for(const n of ['Alpha','Beta','Gamma'])expect(res.byName(elementKey('props',n))?.id).toBe(id);
});

// B51: a hostile entry's ancestry must not be copied into every honest write that follows
test('QA21a an honest write does not inherit a hostile ancestry list',()=>{
 const project=new Y.Doc();const id=createElement(project,'props','Lamp');
 const junk=Array.from({length:50000},(_,i)=>({w:`junk|notes|${i}`,t:String(i)}));
 project.getMap(ELEMENT_FIELDS_MAP).set(`${id}|notes|7`,{v:'hostile',t:'1',ancestors:junk});
 const sv=Y.encodeStateVector(project);const start=performance.now();
 patchElement(project,id,{name:'Lamp',category:'props'},{notes:'honest'});
 const ms=performance.now()-start,bytes=Y.encodeStateAsUpdate(project,sv).length;
 expect(resolveElement(project,id)?.notes).toBe('honest');
 console.log('QA21a honest write after hostile ancestry: bytes',bytes,'ms',Math.round(ms));
 expect(bytes).toBeLessThan(100000);
});
