import { test, expect } from 'vitest';
import * as Y from 'yjs';
import { LineLocks } from '../../../../server/src/lineLocks';
function line(id: string, value: string, owner?: string) {
 const n=new Y.XmlElement('line'); n.setAttribute('id',id); n.setAttribute('type','action');
 if(owner)n.setAttribute('lockedBy',owner);
 const t=new Y.XmlText();n.insert(0,[t]);t.insert(0,value);return n;
}
test('B46 replacement duplicates are removed with multiple locks and nested containers',()=>{
 const d=new Y.Doc(),root=d.getXmlFragment('prosemirror');
 root.insert(0,[line('a','Current A','alice'),line('b','Current B','bob')]);const locks=new LineLocks(d);
 root.delete(0,root.length);const col=new Y.XmlElement('column'),cols=new Y.XmlElement('columns');
 col.insert(0,[line('a','Stale A'),line('b','Stale B'),line('a','Extra A')]);cols.insert(0,[col]);root.insert(0,[cols]);locks.enforce('carol');
 expect(root.toString()).not.toContain('Stale');expect(root.toString()).not.toContain('Extra');
 expect(root.toString().match(/id="a"/g)).toHaveLength(1);expect(root.toString().match(/id="b"/g)).toHaveLength(1);
 expect(root.toString()).toContain('Current A');expect(root.toString()).toContain('Current B');d.destroy();
});
test('B46 reachable locked original rejects an inserted unlocked stale duplicate',()=>{
 const d=new Y.Doc(),root=d.getXmlFragment('prosemirror');root.insert(0,[line('a','Current','alice')]);const locks=new LineLocks(d);
 root.insert(1,[line('a','Stale')]);locks.enforce('bob');
 expect(root.toArray().filter(n=>n instanceof Y.XmlElement&&n.getAttribute('id')==='a')).toHaveLength(1);
 expect(root.toString()).not.toContain('Stale');d.destroy();
});
