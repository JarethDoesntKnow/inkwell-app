import { test, expect } from 'vitest';
import * as Y from 'yjs';
import { LineLocks } from '../../../../server/src/lineLocks';
for (const [attr,value] of [['type','character'],['omitted','true'],['id','hijacked'],['ml','9']]) test(`B19 B56 orphan unlock cannot also change protected ${attr}`,()=>{
 const d=new Y.Doc(),root=d.getXmlFragment('prosemirror'),line=new Y.XmlElement('line');
 line.setAttribute('id','locked');line.setAttribute('type','action');line.setAttribute('lockedBy','departed');line.insert(0,[new Y.XmlText('Protected')]);root.insert(0,[line]);
 const locks=new LineLocks(d,{mayRelease:()=>true});
 d.transact(()=>{line.removeAttribute('lockedBy');line.setAttribute(attr,value);});locks.enforce('owner');
 expect(line.getAttribute(attr)).toBe(attr==='id'?'locked':attr==='type'?'action':undefined);
 d.destroy();
});
