import {test,expect} from 'vitest';
import * as Y from 'yjs';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { writeFdx, parseFdx } from '@inkwell/shared/modules/transfer';
import { collectProduction, withProduction, takeProduction, restoreProduction, setSceneNotes, moveSceneRecord, createElement, addManualItem, elementRecordsById } from '@inkwell/shared/modules/breakdown';

test('QA14a repeated FDX restore does not manufacture duplicate recovery sheets for unchanged live scenes',()=>{
 const project=new Y.Doc();let script=parseFountain('INT. ROOM - DAY\n\nA prop.');
 setSceneNotes(project,'script',script.blocks[0].id,'CONTINUITY NOTE');
 const saved=writeFdx(withProduction(script,collectProduction(project,'script',script)));
 const counts:number[]=[];
 for(let i=0;i<3;i++){
  script=parseFdx(saved);restoreProduction(project,'script',script,takeProduction(script));
  counts.push(collectProduction(project,'script',script)?.removed?.length||0);
 }
 expect(counts).toEqual([0,0,0]);
});

test('QA14a control: repeated JSON restore of the same script keeps one sheet and no recovery sheets',()=>{
 const project=new Y.Doc();let script=parseFountain('INT. ROOM - DAY\n\nA prop.');
 setSceneNotes(project,'script',script.blocks[0].id,'CONTINUITY NOTE');
 const saved=JSON.stringify(withProduction(script,collectProduction(project,'script',script)));
 const counts:number[]=[];
 for(let i=0;i<3;i++){script=JSON.parse(saved);restoreProduction(project,'script',script,takeProduction(script));counts.push(collectProduction(project,'script',script)?.removed?.length||0);}
 expect(counts).toEqual([0,0,0]);
});

test('QA14a FDX re-import: following the recovery prompt (move the deleted-scene sheet back) must not duplicate the note',()=>{
 const project=new Y.Doc();let script=parseFountain('INT. ROOM - DAY\n\nA prop.');
 setSceneNotes(project,'script',script.blocks[0].id,'CONTINUITY NOTE');
 const old=script.blocks[0].id;
 const saved=writeFdx(withProduction(script,collectProduction(project,'script',script)));
 script=parseFdx(saved);restoreProduction(project,'script',script,takeProduction(script));
 moveSceneRecord(project,'script',old,script.blocks[0].id);
 expect(collectProduction(project,'script',script)?.scenes[0].notes).toBe('CONTINUITY NOTE');
});

test('QA14a repeated FDX and JSON re-import keeps one element per name and every tag/item on its original identity',()=>{
 const project=new Y.Doc();let script=parseFountain('INT. ROOM - DAY\n\nMara lifts the lantern.\n\nEXT. YARD - NIGHT\n\nRain.');
 const lantern=createElement(project,'props','Lantern'),mara=createElement(project,'cast','MARA');
 const line=script.blocks[1] as any;line.runs=[{text:'Mara',tags:['t1']},{text:' lifts the '},{text:'lantern',tags:['t2']},{text:'.'}];
 script.meta.tags=[{id:'t1',name:'MARA',color:'#111111',category:'cast',element:true,elementId:mara},{id:'t2',name:'Lantern',color:'#222222',category:'props',element:true,elementId:lantern}];
 const yard=script.blocks.find((b:any)=>b.type==='scene'&&b.runs[0].text.startsWith('EXT'))!.id;
 addManualItem(project,'script',yard,{name:'Rain machine',category:'sfx'});
 const ids=()=>Object.keys(elementRecordsById(project)).sort();
 const before=ids();
 for(const fmt of ['fdx','json','fdx'] as const){
  const prod=collectProduction(project,'script',script);
  const saved=withProduction(script,prod);
  script=fmt==='fdx'?parseFdx(writeFdx(saved)):JSON.parse(JSON.stringify(saved));
  restoreProduction(project,'script',script,takeProduction(script));
  expect(ids()).toEqual(before);
  expect(Object.fromEntries((script.meta.tags||[]).map((t:any)=>[t.name,t.elementId]))).toEqual({MARA:mara,Lantern:lantern});
  const live=collectProduction(project,'script',script)!;
  expect(live.scenes.flatMap((s:any)=>(s.items||[]).map((i:any)=>i.name))).toEqual(['Rain machine']);
 }
});
