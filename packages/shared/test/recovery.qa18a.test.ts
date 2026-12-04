import {test,expect} from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { setSceneNotes, setSceneSnapshot, addManualItem, collectProduction, replaceProduction, readSceneRecords } from '@inkwell/shared/modules/breakdown';
test('QA18a recovery origins stay isolated through arbitrary note and review edits and repeated restores',()=>{
 fc.assert(fc.property(fc.array(fc.record({note:fc.string({minLength:1,maxLength:80}).filter(s=>!!s.trim()),reviewed:fc.boolean()}),{minLength:1,maxLength:8}),fc.integer({min:1,max:6}),(sheets,repeats)=>{
 const p=new Y.Doc(),script=parseFountain('INT. LIVE - DAY\n\nAction.');
 sheets.forEach((s,i)=>{const id=`old|${i}%`;setSceneNotes(p,'one',id,s.note);addManualItem(p,'one',id,{name:`Prop ${i}`,category:'props'});if(s.reviewed)setSceneSnapshot(p,'one',id,{heading:`OLD ${i}`,number:String(i),hash:`saved ${i}`});setSceneNotes(p,'two',id,'OTHER SCRIPT');});
 const saved=collectProduction(p,'one',script);
 for(let n=0;n<repeats;n++){
 sheets.forEach((_,i)=>{const id=`old|${i}%`;setSceneNotes(p,'one',id,`Changed ${n}`);setSceneSnapshot(p,'one',id,n%2?null:{heading:'Changed',number:'999',hash:`new ${n}`});});
 replaceProduction(p,'one',script,saved);
 const records=readSceneRecords(p,'one');expect(Object.keys(records).filter(k=>k.startsWith('old|'))).toHaveLength(sheets.length);
 sheets.forEach((s,i)=>{const r=records[`old|${i}%`];expect(r.notes).toBe(s.note);expect(r.items.map(x=>x.name)).toEqual([`Prop ${i}`]);expect(r.snapshot).toEqual(s.reviewed?{heading:`OLD ${i}`,number:String(i),hash:`saved ${i}`}:undefined);expect(readSceneRecords(p,'two')[`old|${i}%`].notes).toBe('OTHER SCRIPT');});
 }
 p.destroy();
 }),{numRuns:Number(process.env.FUZZ_RUNS||100)});
});
