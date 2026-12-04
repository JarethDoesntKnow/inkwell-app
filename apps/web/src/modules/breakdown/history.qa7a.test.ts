import { test, expect } from 'vitest';
import * as Y from 'yjs';
import { setSceneNotes, addManualItem, setSceneSnapshot, readSceneRecords, removeSceneRecord, moveSceneRecord } from '@inkwell/shared/modules/breakdown';
import { breakdownEdit, breakdownHistory } from './history';

for (const operation of ['discard', 'move'] as const) test(`QA7a undo ${operation} restores shared notes with items and review`, () => {
 const p = new Y.Doc();
 setSceneNotes(p, 'doc', 'old', 'Continuity from deleted scene');
 setSceneNotes(p, 'doc', 'target', 'Target continuity');
 addManualItem(p, 'doc', 'old', {category:'props', name:'Lamp'});
 setSceneSnapshot(p,'doc','old',{number:'1',heading:'INT. ROOM',hash:'hash'});
 const before = readSceneRecords(p,'doc');
 breakdownEdit(p,()=>operation==='discard'?removeSceneRecord(p,'doc','old'):moveSceneRecord(p,'doc','old','target'));
 breakdownHistory(p).undo();
 expect(readSceneRecords(p,'doc')).toEqual(before);
});
