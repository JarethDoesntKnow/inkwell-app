import {test,expect} from 'vitest';
import * as Y from 'yjs';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { setSceneSnapshot, setSceneNotes, collectProduction, replaceProduction, readSceneRecords } from '@inkwell/shared/modules/breakdown';

for(const reviewed of [false,true])test(`QA17a restoring recovery sheet replaces later review state reviewed=${reviewed} without duplicating`,()=>{
 const project=new Y.Doc();const script=parseFountain('INT. ROOM - DAY\n\nA lamp.');
 const savedSnapshot={heading:'INT. OLD ROOM - DAY',number:'2',hash:'saved'};
 setSceneNotes(project,'script','deleted-scene','Saved note');
 if(reviewed)setSceneSnapshot(project,'script','deleted-scene',savedSnapshot);
 const saved=collectProduction(project,'script',script);
 setSceneSnapshot(project,'script','deleted-scene',{heading:'INT. NEW ROOM - NIGHT',number:'5',hash:'later review'});
 setSceneNotes(project,'script','deleted-scene','Later note');
 replaceProduction(project,'script',script,saved);
 const records=readSceneRecords(project,'script');
 expect.soft(Object.keys(records).filter(id=>id!==script.blocks[0].id)).toEqual(['deleted-scene']);
 expect.soft(records['deleted-scene'].notes).toBe('Saved note');
 expect.soft(records['deleted-scene'].snapshot).toEqual(reviewed?savedSnapshot:undefined);
 project.destroy();
});
