import { test, expect } from 'vitest';
import * as Y from 'yjs';
import { addManualItem, readSceneRecords, setSceneNotes } from '@inkwell/shared/modules/breakdown';
import { writeMeta, readMeta } from '@inkwell/shared/kernel';
function pair() { const a = new Y.Doc(), b = new Y.Doc(); a.getMap('seed').set('x', 1); Y.applyUpdate(b, Y.encodeStateAsUpdate(a)); return [a,b]; }
function merge(a: Y.Doc,b: Y.Doc) { const x=Y.encodeStateAsUpdate(a),y=Y.encodeStateAsUpdate(b); Y.applyUpdate(a,y); Y.applyUpdate(b,x); }
test('B13 offline concurrent manual items merge and differently capitalized items deduplicate',()=>{
 const [a,b]=pair(); addManualItem(a,'d','s',{category:'props',name:'Kettle'}); addManualItem(b,'d','s',{category:'props',name:'KETTLE'}); addManualItem(a,'d','s',{category:'props',name:'Cup'}); addManualItem(b,'d','s',{category:'props',name:'Plate'}); merge(a,b);
 expect(readSceneRecords(a,'d')).toEqual(readSceneRecords(b,'d')); expect(readSceneRecords(a,'d').s.items).toHaveLength(3);
});
test('B13 concurrent notes retain both users contributions after reconnect',()=>{
 const [a,b]=pair(); setSceneNotes(a,'d','s','Alice: bring kettle'); setSceneNotes(b,'d','s','Bob: bring cups'); merge(a,b);
 expect(readSceneRecords(a,'d').s.notes).toContain('Alice:'); expect(readSceneRecords(a,'d').s.notes).toContain('Bob:');
});
test('B13 simultaneous tag definitions retain both definitions after reconnect',()=>{
 const [a,b]=pair(); writeMeta(a,{tags:[{id:'tag-a',name:'Kettle',category:'Props',color:'#fff'}]}); writeMeta(b,{tags:[{id:'tag-b',name:'Cup',category:'Props',color:'#fff'}]}); merge(a,b);
 expect(readMeta(a).tags?.map(t=>t.id).sort()).toEqual(['tag-a','tag-b']);
});
