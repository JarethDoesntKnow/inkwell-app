// builder: stable identities keep raw tags and record keys unchanged; resolve display names through project records.
import { createElement, scriptWithElementNames } from '@inkwell/shared/modules/breakdown';
import { ydocToScript } from '@inkwell/shared/kernel';
import { expect, test } from 'vitest';
import * as Y from 'yjs';
import { LineLocks } from '../../../../server/src/lineLocks';
import { patchElement, readElementRecords, addManualItem, readSceneRecords, freeElementName, removeElement } from '@inkwell/shared/modules/breakdown';
import { setTagDef } from '@inkwell/shared/modules/tagging-filters';
import { readMeta } from '@inkwell/shared/kernel';
import { renameElement } from './rename';
import { breakdownHistory } from './history';
function clone(a:Y.Doc){const b=new Y.Doc();Y.applyUpdate(b,Y.encodeStateAsUpdate(a));return b;}
function merge(...ds:Y.Doc[]){const us=ds.map(d=>Y.encodeStateAsUpdate(d));for(const d of ds)for(const u of us)Y.applyUpdate(d,u);}
function fixture(){const d=new Y.Doc();patchElement(d,'props:kettle',{name:'Kettle',category:'props'},{source:'initial'});addManualItem(d,'doc','scene',{name:'Kettle',category:'props'});return d;}
test('B19 server protects locked line attributes as well as content',()=>{
 const d=new Y.Doc(),line=new Y.XmlElement('line');d.getXmlFragment('prosemirror').insert(0,[line]);line.setAttribute('type','action');line.setAttribute('id','protected');const text=new Y.XmlText();line.insert(0,[text]);text.insert(0,'Keep me');const locks=new LineLocks(d);line.setAttribute('lockedBy','alice');locks.enforce('alice');
 line.setAttribute('type','scene');line.setAttribute('id','forged');locks.enforce('bob');
 expect(line.getAttribute('type')).toBe('action');expect(line.getAttribute('id')).toBe('protected');
});
test('B20 B35 undo own rename after a remote rename preserves the remote name',()=>{
 const a=fixture(),b=clone(a);breakdownHistory(a);renameElement(a,[],'props:kettle','Copper');merge(a,b);renameElement(b,[],'props:copper','Silver');merge(a,b);breakdownHistory(a).undo();merge(a,b);
 expect(Object.keys(readElementRecords(a))).toEqual(['props:silver']);expect(readSceneRecords(a,'doc').scene.items[0].name).toBe('Silver');
});
test('B24 B30 three offline branches merge fields and tags after multiple sequential renames',()=>{
 const a=fixture(),b=clone(a),c=clone(a),sa=new Y.Doc();setTagDef(sa,{id:'t',name:'Kettle',category:'Props',element:true,color:'#fff'});const sb=clone(sa),sc=clone(sa);
 for(const [old,next] of [['kettle','Copper'],['copper','Silver'],['silver','Gold']])renameElement(a,[sa],`props:${old}`,next);
 patchElement(b,'props:kettle',{name:'Kettle',category:'props'},{department:'Bob'});patchElement(c,'props:kettle',{name:'Kettle',category:'props'},{notes:'Carol'});addManualItem(b,'doc','other',{name:'Kettle',category:'props'});setTagDef(sc,{id:'offline',name:'Kettle',category:'Props',element:true,color:'#fff'});merge(a,b,c);merge(sa,sb,sc);
 for(const d of [a,b,c]){expect(Object.keys(readElementRecords(d))).toEqual(['props:gold']);expect(readElementRecords(d)['props:gold']).toMatchObject({department:'Bob',notes:'Carol',source:'initial'});expect(readSceneRecords(d,'doc').other.items[0].name).toBe('Gold');}
 expect(scriptWithElementNames(a, ydocToScript(sa)).meta.tags?.map(t=>t.name)).toEqual(['Gold','Gold']);
});

test('B36 deletion covers rename family and intentional old-name reuse keeps fields separate',()=>{
 const a=fixture();renameElement(a,[],'props:kettle','Copper');renameElement(a,[],'props:copper','Silver');const newId=createElement(a,'props','Kettle');patchElement(a,newId,{name:'Kettle',category:'props'},{notes:'new item'});
 expect(readElementRecords(a)['props:kettle']).toEqual({name:'Kettle',category:'props',notes:'new item'});expect(readElementRecords(a)['props:silver'].source).toBe('initial');removeElement(a,'props:silver');expect(Object.keys(readElementRecords(a))).toEqual(['props:kettle']);
});
