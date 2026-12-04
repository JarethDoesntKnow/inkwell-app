// builder: stable identities keep raw tags and record keys unchanged; resolve display names through project records.
import { createElement, scriptWithElementNames } from '@inkwell/shared/modules/breakdown';
import { ydocToScript } from '@inkwell/shared/kernel';
import { test, expect } from 'vitest';
import * as Y from 'yjs';
import { patchElement, readElementRecords, addManualItem, readSceneRecords, setSceneNotes, moveSceneRecord } from '@inkwell/shared/modules/breakdown';
import { setTagDef } from '@inkwell/shared/modules/tagging-filters';
import { readMeta } from '@inkwell/shared/kernel';
import { renameElement } from './rename';
import { breakdownEdit, breakdownHistory } from './history';
function clone(a:Y.Doc) {const b=new Y.Doc();Y.applyUpdate(b,Y.encodeStateAsUpdate(a));return b;}
function merge(a:Y.Doc,b:Y.Doc) {const x=Y.encodeStateAsUpdate(a),y=Y.encodeStateAsUpdate(b);Y.applyUpdate(a,y);Y.applyUpdate(b,x);}
function fixture(){const a=new Y.Doc();patchElement(a,'props:kettle',{name:'Kettle',category:'props'},{source:'original'});addManualItem(a,'d','s',{name:'Kettle',category:'props'});return [a,clone(a)];}
test('B24 concurrent rename and field edit preserve a single renamed record with latest field',()=>{const [a,b]=fixture();renameElement(a,[],'props:kettle','Copper kettle');patchElement(b,'props:kettle',{name:'Kettle',category:'props'},{source:'new supplier'});merge(a,b);expect.soft(Object.keys(readElementRecords(a))).toEqual(['props:copper kettle']);expect(readElementRecords(a)['props:copper kettle'].source).toBe('new supplier');});
test('B24 two concurrent renames keep one identity shared by records sheets and tags',()=>{const [a,b]=fixture();const sa=new Y.Doc();setTagDef(sa,{id:'t',name:'Kettle',category:'Props',color:'#fff',element:true});const sb=clone(sa);renameElement(a,[sa],'props:kettle','Copper kettle');renameElement(b,[sb],'props:kettle','Silver kettle');merge(a,b);merge(sa,sb);const records=readElementRecords(a);expect(Object.keys(records)).toHaveLength(1);expect(readSceneRecords(a,'d').s.items[0].name).toBe(Object.values(records)[0].name);expect(scriptWithElementNames(a, ydocToScript(sa)).meta.tags![0].name).toBe(Object.values(records)[0].name);});
test('B24 rename concurrent with manual old-name addition follows alias',()=>{const [a,b]=fixture();renameElement(a,[],'props:kettle','Copper kettle');addManualItem(b,'d','s2',{name:'KETTLE',category:'props'});merge(a,b);expect(readSceneRecords(a,'d').s2.items).toEqual([{name:'Copper kettle',category:'props'}]);});
test('B13 concurrent capital variants deduplicate manual items',()=>{const a=new Y.Doc(),b=clone(a);addManualItem(a,'d','s',{name:'Kettle',category:'props'});addManualItem(b,'d','s',{name:'KETTLE',category:'props'});merge(a,b);expect(readSceneRecords(a,'d').s.items).toHaveLength(1);expect(readSceneRecords(a,'d')).toEqual(readSceneRecords(b,'d'));});
test('B23 undo move preserves remote appended destination notes',()=>{const a=new Y.Doc();setSceneNotes(a,'d','s','source');setSceneNotes(a,'d','t','target');const b=clone(a);breakdownEdit(a,()=>moveSceneRecord(a,'d','s','t'));merge(a,b);setSceneNotes(b,'d','t','target\nsource remote');merge(a,b);breakdownHistory(a).undo();merge(a,b);expect(readSceneRecords(a,'d').s.notes).toBe('source');expect(readSceneRecords(a,'d').t.notes).toBe('target remote');});
