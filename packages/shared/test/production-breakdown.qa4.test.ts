import {test,expect} from 'vitest';
import * as Y from 'yjs';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { computeBreakdown, writeBreakdownCsv, writeElementsCsv, writeBreakdownHtml, addManualItem, readSceneRecords, remapBreakdownDocs, setSceneNotes } from '@inkwell/shared/modules/breakdown';
import { type Line } from '@inkwell/shared/kernel';

for (const kind of ['scenes','elements']) test(`QA4 ${kind} CSV excludes revision-cut scene and its exclusive prop`,()=>{
 const doc=parseFountain('INT. ROOM - DAY\n\nA lamp waits.\n\nEXT. ROAD - NIGHT\n\nA car waits.\n');
 const heading=(doc.blocks as Line[]).find(l=>l.type==='scene')!;
 heading.runs=heading.runs.map(r=>({...r,del:true}));
 const b=computeBreakdown(doc,undefined,{manual:{[heading.id]:[{category:'props',name:'Cut-only lamp'}]}});
 expect(writeBreakdownHtml(doc,{},b)).not.toContain('Cut-only lamp');
 expect(kind==='scenes'?writeBreakdownCsv(doc,b):writeElementsCsv(doc,{},b)).not.toContain('Cut-only lamp');
});

test('QA4 concurrent offline additions merge and document remapping isolates other scripts',()=>{
 const a=new Y.Doc();const b=new Y.Doc();
 addManualItem(a,'first','scene',{category:'props',name:'Lamp'});
 addManualItem(b,'first','scene',{category:'vehicles',name:'Car'});
 Y.applyUpdate(a,Y.encodeStateAsUpdate(b));Y.applyUpdate(b,Y.encodeStateAsUpdate(a));
 expect(readSceneRecords(a,'first')).toEqual(readSceneRecords(b,'first'));
 expect(readSceneRecords(a,'first').scene.items).toHaveLength(2);
 setSceneNotes(a,'second','scene','Other script');
 remapBreakdownDocs(a,new Map([['first','copy']]));
 expect(readSceneRecords(a,'first')).toEqual({});
 expect(readSceneRecords(a,'copy').scene.items).toHaveLength(2);
 expect(readSceneRecords(a,'second').scene.notes).toBe('Other script');
});

test('QA4 dual dialogue tags from both columns belong to the surrounding scene',()=>{
 const doc=parseFountain('INT. ROOM - DAY\n\nALICE\nHello.\n\nBOB ^\nGoodbye.\n');
 expect(doc.blocks.some(b=>b.kind==='columns')).toBe(true);
 doc.meta.tags=[{id:'radio',name:'Radio',category:'Props',color:'#a371f7',element:true}];
 for(const block of doc.blocks) if(block.kind==='columns') for(const col of block.columns) for(const line of col) if(line.type==='dialogue') line.runs=[{text:'Radio',tags:['radio']}];
 const b=computeBreakdown(doc);
 expect(b.scenes).toHaveLength(1);
 expect(b.scenes[0].items.cast.map(i=>i.name)).toEqual(['ALICE','BOB']);
 expect(b.scenes[0].items.props[0]).toMatchObject({name:'Radio',count:2});
});
