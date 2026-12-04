import {test,expect} from 'vitest';
import * as Y from 'yjs';
import { parseFountain, writeJson, parseJson } from '@inkwell/shared/modules/transfer';
import { sceneIdsInOrder, setSceneNotes, addManualItem, setSceneSnapshot, readSceneRecords, collectProduction, withProduction, takeProduction, restoreProduction } from '@inkwell/shared/modules/breakdown';

test('QA8a deleted scene recoverable sheet survives portable backup roundtrip',()=>{
 const script=parseFountain('INT. ROOM - DAY\n\nQuiet.');const p=new Y.Doc();
 const sid=sceneIdsInOrder(script)[0];
 setSceneNotes(p,'d',sid,'Irreplaceable deleted scene notes');
 addManualItem(p,'d',sid,{category:'props',name:'Heirloom'});
 setSceneSnapshot(p,'d',sid,{number:'1',heading:'INT. ROOM - DAY',hash:'reviewed'});
 script.blocks=[];
 const restored=parseJson(writeJson(withProduction(script,collectProduction(p,'d',script))));
 const q=new Y.Doc();restoreProduction(q,'new',restored,takeProduction(restored));
 expect(Object.values(readSceneRecords(q,'new'))).toEqual(Object.values(readSceneRecords(p,'d')));
});
