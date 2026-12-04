import {test,expect} from 'vitest';
import * as Y from 'yjs';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { addManualItem, setSceneNotes, readSceneRecords, collectProduction, restoreProduction, readProduction, sceneIdsInOrder } from '@inkwell/shared/modules/breakdown';
import { type Line } from '@inkwell/shared/kernel';

for(const id of ['scene|part','scene|i|props:lamp','__proto__']) test(`QA5 imported scene id ${id} preserves its own sheet and export`,()=>{
 const doc=parseFountain('INT. ROOM - DAY\n\nA lamp waits.\n');
 doc.blocks[0].id=id;
 const y=new Y.Doc();
 addManualItem(y,'script',id,{category:'props',name:'Lamp'});
 setSceneNotes(y,'script',id,'Continuity note');
 expect.soft(readSceneRecords(y,'script')[id]?.notes).toBe('Continuity note');
 expect.soft(collectProduction(y,'script',doc)?.scenes[0]?.notes).toBe('Continuity note');
});

test('QA5 portable metadata retains records for revision-cut scenes for future restoration',()=>{
 const doc=parseFountain('INT. ROOM - DAY\n\nA lamp waits.\n');
 const heading=doc.blocks[0] as Line;heading.runs=heading.runs.map(r=>({...r,del:true}));
 const y=new Y.Doc();const id=sceneIdsInOrder(doc)[0];
 addManualItem(y,'script',id,{category:'props',name:'Lamp'});
 setSceneNotes(y,'script',id,'Continuity note');
 const p=collectProduction(y,'script',doc);
 const copy=new Y.Doc();restoreProduction(copy,'copy',doc,readProduction(JSON.parse(JSON.stringify(p))));
 expect(readSceneRecords(copy,'copy')[id]).toMatchObject({notes:'Continuity note',items:[{name:'Lamp',category:'props'}]});
});

test('QA5 malformed portable values cannot create invalid scene records',()=>{
 const doc=parseFountain('INT. ROOM - DAY\n\nA lamp waits.\n');const y=new Y.Doc();
 const p=readProduction({version:1,scenes:[null,[],{scene:-1,notes:'bad'},{scene:Infinity,notes:'bad'},{scene:0,items:[null,{name:2,category:'props'},{name:'Lamp',category:'constructor'}],notes:'<script>alert(1)</script>'}]});
 restoreProduction(y,'script',doc,p);
 const records=Object.values(readSceneRecords(y,'script'));
 expect(records).toHaveLength(1);expect(records[0].items).toHaveLength(1);
 expect(records[0].notes).toBe('<script>alert(1)</script>');
});
