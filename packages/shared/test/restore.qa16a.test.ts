import {test,expect} from 'vitest';
import * as Y from 'yjs';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { setSceneSnapshot, collectProduction, replaceProduction, readSceneRecords } from '@inkwell/shared/modules/breakdown';

test('QA16a local restore recovers the saved review snapshot of live scenes',()=>{
 const doc=new Y.Doc(),script=parseFountain('INT. ROOM - DAY\n\nA lamp.'),sid=script.blocks[0].id;
 const savedSnapshot={heading:'INT. ROOM - DAY',number:'1',hash:'original'};
 setSceneSnapshot(doc,'script',sid,savedSnapshot);
 const saved=collectProduction(doc,'script',script);
 setSceneSnapshot(doc,'script',sid,{heading:'INT. ROOM - NIGHT',number:'2',hash:'later'});
 replaceProduction(doc,'script',script,saved);
 expect(readSceneRecords(doc,'script')[sid].snapshot).toEqual(savedSnapshot);doc.destroy();
});

test('restoring an unreviewed backup removes a later review snapshot',()=>{
 const doc=new Y.Doc(),script=parseFountain('INT. ROOM - DAY\n\nA lamp.'),sid=script.blocks[0].id;
 const saved=collectProduction(doc,'script',script);
 setSceneSnapshot(doc,'script',sid,{heading:'INT. ROOM - DAY',number:'1',hash:'later'});
 replaceProduction(doc,'script',script,saved);
 expect(readSceneRecords(doc,'script')[sid]?.snapshot).toBeUndefined();doc.destroy();
});
