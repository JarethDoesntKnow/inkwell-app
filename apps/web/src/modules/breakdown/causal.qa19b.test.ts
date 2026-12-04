import {test,expect,vi} from 'vitest';
import * as Y from 'yjs';
import { createElement, patchElement, resolveElement, ELEMENT_FIELDS_MAP } from '@inkwell/shared/modules/breakdown';
import {breakdownEdit,breakdownHistory} from './history';
import {DocValidator} from '../../../../server/src/docValidators';
const permutations=(xs:number[]):number[][]=>xs.length?xs.flatMap((x,i)=>permutations(xs.filter((_,j)=>i!==j)).map(p=>[x,...p])):[[]];
for(const order of permutations([0,1,2,3]))test(`B20 B34 B54 B57 B65 B69 four-copy causal chain, undo and reload delivery ${order}`,()=>{
 const seed=new Y.Doc(),id=createElement(seed,'props','Radio');
 const copies=Array.from({length:4},()=>{const d=new Y.Doc();Y.applyUpdate(d,Y.encodeStateAsUpdate(seed));return d;});
 const clock=vi.spyOn(Date,'now').mockReturnValue(1);
 try{
 copies[0].getMap(ELEMENT_FIELDS_MAP).set(`${id}|source|999`,{v:'maximum',t:'9'.repeat(20)});
 for(let i=0;i<4;i++){
  if(i)Y.applyUpdate(copies[i],Y.encodeStateAsUpdate(copies[i-1]));
  breakdownEdit(copies[i],()=>patchElement(copies[i],id,{name:'Radio',category:'props'},{source:`writer${i}`,notes:`note${i}`}));
  expect(resolveElement(copies[i],id)?.source).toBe(`writer${i}`);
 }
 const updates=copies.map(d=>Y.encodeStateAsUpdate(d));
 for(const i of order){Y.applyUpdate(seed,updates[i]);new DocValidator(seed,'project').run();}
 for(const d of copies)Y.applyUpdate(d,Y.encodeStateAsUpdate(seed));
 for(const d of [seed,...copies])expect(resolveElement(d,id)).toMatchObject({source:'writer3',notes:'note3'});
 breakdownHistory(copies[3]).undo();
 for(const d of [seed,...copies])Y.applyUpdate(d,Y.encodeStateAsUpdate(copies[3]));
 for(const d of [seed,...copies])expect(resolveElement(d,id)).toMatchObject({source:'writer2',notes:'note2'});
 breakdownHistory(copies[3]).redo();
 for(const d of [seed,...copies])Y.applyUpdate(d,Y.encodeStateAsUpdate(copies[3]));
 const fresh=new Y.Doc();Y.applyUpdate(fresh,Y.encodeStateAsUpdate(seed));new DocValidator(fresh,'project').run();
 clock.mockReturnValue(9000000000000);expect(resolveElement(fresh,id)).toMatchObject({source:'writer3',notes:'note3'});fresh.destroy();
 }finally{clock.mockRestore();for(const d of [seed,...copies])d.destroy();}
});

import { parseFountain } from '@inkwell/shared/modules/transfer';
import { replaceScriptInYdoc, ydocToScript } from '@inkwell/shared/kernel';
import { sceneList } from '@inkwell/shared/modules/pagination';
import { sceneSnapshots, sceneChanges, setSceneSnapshot, readSceneRecords } from '@inkwell/shared/modules/breakdown';
for(const reversed of [false,true])test(`B7 a stale concurrent review cannot clear unseen script edits, reversed=${reversed}`,()=>{
 const script=new Y.Doc(),project=new Y.Doc();replaceScriptInYdoc(script,parseFountain('INT. ROOM - DAY\n\nRadio crackles.\n'));
 const initial=ydocToScript(script),sid=sceneList(initial)[0].id;
 const snapshot=sceneSnapshots(initial,sceneList(initial)).get(sid)!;setSceneSnapshot(project,'doc',sid,snapshot);
 const a=new Y.Doc(),b=new Y.Doc();for(const d of [a,b])Y.applyUpdate(d,Y.encodeStateAsUpdate(script));
 const pa=new Y.Doc();Y.applyUpdate(pa,Y.encodeStateAsUpdate(project));
 const line=(d:Y.Doc)=>(d.getXmlFragment('prosemirror').toArray() as Y.XmlElement[]).find(n=>n.getAttribute('type')==='action')!.get(0) as Y.XmlText;
 line(a).insert(0,'Alice ');line(b).insert(line(b).length,' Bob');
 const seen=ydocToScript(a);setSceneSnapshot(pa,'doc',sid,sceneSnapshots(seen,sceneList(seen)).get(sid)!);
 for(const d of reversed?[b,a]:[a,b])Y.applyUpdate(script,Y.encodeStateAsUpdate(d));Y.applyUpdate(project,Y.encodeStateAsUpdate(pa));
 const merged=ydocToScript(script),after=sceneSnapshots(merged,sceneList(merged)).get(sid);
 expect(sceneChanges(readSceneRecords(project,'doc')[sid].snapshot,after)).toContain('content');
 const fresh=new Y.Doc();Y.applyUpdate(fresh,Y.encodeStateAsUpdate(project));expect(sceneChanges(readSceneRecords(fresh,'doc')[sid].snapshot,after)).toContain('content');
 for(const d of [script,project,a,b,pa,fresh])d.destroy();
});
