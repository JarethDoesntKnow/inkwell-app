import {test, expect} from 'vitest';
import * as Y from 'yjs';
import {LineLocks} from '../../../../server/src/lineLocks';
for (const attack of ['marks','content','replacement'] as const) test(`B49 B58 orphan release bundled with ${attack} preserves protected identity and content`,()=>{
 const doc=new Y.Doc(), root=doc.getXmlFragment('prosemirror');
 const line=new Y.XmlElement('line');line.setAttribute('id','protected');line.setAttribute('type','action');line.setAttribute('lockedBy','departed');
 const text=new Y.XmlText('Original');line.insert(0,[text]);root.insert(0,[line]);text.format(0,8,{bold:{}});
 const before=JSON.stringify(text.toDelta());const locks=new LineLocks(doc,{mayRelease:()=>true});
 doc.transact(()=>{
 line.removeAttribute('lockedBy');
 if(attack==='marks')text.format(0,8,{bold:null,italic:{}});
 if(attack==='content')text.insert(0,'Forged');
 if(attack==='replacement') {root.delete(0,1);const clone=new Y.XmlElement('line');clone.setAttribute('id','protected');clone.setAttribute('type','action');clone.insert(0,[new Y.XmlText('Forged')]);root.insert(0,[clone]);}
 });locks.enforce('owner');
 const surviving=root.toArray() as Y.XmlElement[];expect(surviving).toHaveLength(1);
 expect(surviving[0].getAttribute('id')).toBe('protected');expect(surviving[0].getAttribute('lockedBy')).toBe('departed');
 expect(JSON.stringify((surviving[0].get(0) as Y.XmlText).toDelta())).toBe(before);doc.destroy();
});
