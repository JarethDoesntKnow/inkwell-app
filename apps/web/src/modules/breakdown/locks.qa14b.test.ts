import { test, expect } from 'vitest';
import * as Y from 'yjs';
import { LineLocks } from '../../../../server/src/lineLocks';

for (const operation of ['move', 'split', 'join', 'unlock', 'tag', 'ancestor-id'] as const) test(`B19 B37 B46 B49 protected line survives forged ${operation} and wire reload`, () => {
 const d=new Y.Doc(), root=d.getXmlFragment('prosemirror');
 const line=new Y.XmlElement('line');line.setAttribute('id','protected');line.setAttribute('lockedBy','alice');line.setAttribute('type','action');line.insert(0,[new Y.XmlText('Protected words')]);root.insert(0,[line]);const locks=new LineLocks(d);
 if(operation==='unlock')line.removeAttribute('lockedBy');
 if(operation==='tag')(line.get(0) as Y.XmlText).format(0,9,{'tag--forged':{id:'forged'}});
 if(operation==='join')(line.get(0) as Y.XmlText).insert(0,'Joined words ');
 if(operation==='split'){(line.get(0) as Y.XmlText).delete(9,6);const part=new Y.XmlElement('line');part.setAttribute('id','protected');part.insert(0,[new Y.XmlText('words')]);root.insert(1,[part]);}
 if(operation==='move'){const copy=line.clone();root.delete(0,1);const cols=new Y.XmlElement('columns'),col=new Y.XmlElement('column');col.insert(0,[copy]);cols.insert(0,[col]);root.insert(0,[cols]);}
 if(operation==='ancestor-id'){const cols=new Y.XmlElement('columns');cols.setAttribute('id','protected');root.insert(0,[cols]);}
 locks.enforce('bob');
 const fresh=new Y.Doc();Y.applyUpdate(fresh,Y.encodeStateAsUpdate(d));new LineLocks(fresh);
 const found:Y.XmlElement[]=[];function visit(p:Y.XmlFragment|Y.XmlElement){for(const n of p.toArray())if(n instanceof Y.XmlElement){if(n.getAttribute('id')==='protected')found.push(n);visit(n);}}visit(fresh.getXmlFragment('prosemirror'));
 expect(found).toHaveLength(1);expect(found[0].getAttribute('lockedBy')).toBe('alice');expect((found[0].get(0) as Y.XmlText).toDelta()).toEqual([{insert:'Protected words'}]);d.destroy();fresh.destroy();
});

// ---- QA14b round-14 additions -------------------------------------------------------------
function ln(id: string, value: string, owner?: string) {
 const n=new Y.XmlElement('line');n.setAttribute('id',id);n.setAttribute('type','action');
 if(owner)n.setAttribute('lockedBy',owner);const t=new Y.XmlText();n.insert(0,[t]);t.insert(0,value);return n;
}
const lines=(d:Y.Doc)=>{const out:{id:string;text:string;owner?:string;type?:string}[]=[];const walk=(p:Y.XmlFragment|Y.XmlElement)=>{for(const n of p.toArray())if(n instanceof Y.XmlElement){if(n.nodeName==='line')out.push({id:String(n.getAttribute('id')),text:n.toArray().map(t=>(t as Y.XmlText).toString()).join(''),owner:n.getAttribute('lockedBy') as string|undefined,type:n.getAttribute('type') as string|undefined});else walk(n);}};walk(d.getXmlFragment('prosemirror'));return out;};
const reload=(d:Y.Doc)=>{const f=new Y.Doc();Y.applyUpdate(f,Y.encodeStateAsUpdate(d));new LineLocks(f);return f;};

test('B19 B46 wiping the whole script restores every locked line once, in order, with the unlocked lines gone',()=>{
 const d=new Y.Doc(),root=d.getXmlFragment('prosemirror');
 root.insert(0,[ln('u1','free one'),ln('a','Alice A','alice'),ln('u2','free two'),ln('b','Alice B','alice'),ln('u3','free three')]);const locks=new LineLocks(d);
 root.delete(0,root.length);root.insert(0,[ln('n1','bob new')]);locks.enforce('bob');
 const got=lines(reload(d));
 expect(got.filter(l=>l.id==='a')).toHaveLength(1);expect(got.filter(l=>l.id==='b')).toHaveLength(1);
 expect(got.findIndex(l=>l.id==='a')).toBeLessThan(got.findIndex(l=>l.id==='b'));
 expect(got.map(l=>l.text)).toContain('bob new');expect(got.find(l=>l.id==='a')?.text).toBe('Alice A');
});

test('B19 a forged change to a locked line does not undo the same update\'s legitimate edits elsewhere',()=>{
 const d=new Y.Doc(),root=d.getXmlFragment('prosemirror');root.insert(0,[ln('a','Locked words','alice'),ln('free','Free words')]);const locks=new LineLocks(d);
 d.transact(()=>{(root.get(0) as Y.XmlElement).setAttribute('type','character');((root.get(1) as Y.XmlElement).get(0) as Y.XmlText).insert(0,'Bob ');});locks.enforce('bob');
 const got=lines(reload(d));expect(got.find(l=>l.id==='a')).toMatchObject({text:'Locked words',type:'action',owner:'alice'});expect(got.find(l=>l.id==='free')?.text).toBe('Bob Free words');
});

test('B37 an offline update made before the owner\'s latest edit cannot change the locked line; the owner\'s edit stays',()=>{
 const server=new Y.Doc(),root=server.getXmlFragment('prosemirror');root.insert(0,[ln('a','Draft','alice')]);const locks=new LineLocks(server);
 const bob=new Y.Doc();Y.applyUpdate(bob,Y.encodeStateAsUpdate(server));
 const alice=new Y.Doc();Y.applyUpdate(alice,Y.encodeStateAsUpdate(server));
 ((alice.getXmlFragment('prosemirror').get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(5,' by Alice');
 Y.applyUpdate(server,Y.encodeStateAsUpdate(alice,Y.encodeStateVector(server)));locks.enforce('alice');
 const bl=bob.getXmlFragment('prosemirror').get(0) as Y.XmlElement;(bl.get(0) as Y.XmlText).insert(0,'BOB ');bl.removeAttribute('lockedBy');
 Y.applyUpdate(server,Y.encodeStateAsUpdate(bob,Y.encodeStateVector(server)));locks.enforce('bob');
 expect(lines(reload(server))).toEqual([{id:'a',text:'Draft by Alice',owner:'alice',type:'action'}]);
});

test('B19 owner may move her locked line into columns and it stays hers and locked',()=>{
 const d=new Y.Doc(),root=d.getXmlFragment('prosemirror');root.insert(0,[ln('a','Mine','alice'),ln('x','other')]);const locks=new LineLocks(d);
 d.transact(()=>{const copy=(root.get(0) as Y.XmlElement).clone();root.delete(0,1);const cols=new Y.XmlElement('columns'),col=new Y.XmlElement('column');col.insert(0,[copy]);cols.insert(0,[col]);root.insert(1,[cols]);});locks.enforce('alice');
 const f=reload(d);expect(lines(f)).toEqual([{id:'x',text:'other',type:'action',owner:undefined},{id:'a',text:'Mine',owner:'alice',type:'action'}]);
 expect((f.getXmlFragment('prosemirror').get(1) as Y.XmlElement).nodeName).toBe('columns');
 // and bob still cannot change it at its new place
 const col=((d.getXmlFragment('prosemirror').get(1) as Y.XmlElement).get(0) as Y.XmlElement);((col.get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(0,'X');locks.enforce('bob');
 expect(lines(reload(d)).find(l=>l.id==='a')?.text).toBe('Mine');
});

test('B19 B49 a nested Yjs value inside a tag mark on a locked line is stripped, the line is unchanged and the doc reloads',()=>{
 const d=new Y.Doc(),root=d.getXmlFragment('prosemirror');root.insert(0,[ln('a','Locked words','alice')]);const locks=new LineLocks(d);
 ((root.get(0) as Y.XmlElement).get(0) as Y.XmlText).format(0,6,{'tag--x':{id:new Y.Map() as unknown as string}});locks.enforce('bob');
 const f=reload(d);const t=((f.getXmlFragment('prosemirror').get(0) as Y.XmlElement).get(0) as Y.XmlText);
 expect(t.toDelta()).toEqual([{insert:'Locked words'}]);expect(lines(f)[0].owner).toBe('alice');
});

test('B19 repeated forged attempts never move the saved lock baseline',()=>{
 const d=new Y.Doc(),root=d.getXmlFragment('prosemirror');root.insert(0,[ln('a','Base','alice')]);const locks=new LineLocks(d);
 for(let i=0;i<5;i++){const l=root.get(0) as Y.XmlElement;(l.get(0) as Y.XmlText).insert(0,`F${i}`);l.setAttribute('lockedBy','bob');locks.enforce('bob');}
 // bob claims to be the owner now; his "own" edit must still be refused
 ((root.get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(0,'Z');locks.enforce('bob');
 expect(lines(reload(d))).toEqual([{id:'a',text:'Base',owner:'alice',type:'action'}]);
});

test('B19 a line locked by someone who left the project can still be released by the project owner (orphaned lock)',()=>{
 // Nothing in the server lets anyone but the lock holder release a lock: a lock held by a removed or deleted user is permanent.
 const d=new Y.Doc(),root=d.getXmlFragment('prosemirror');root.insert(0,[ln('a','Frozen','departed-user')]);
 // builder: LineLocks has no membership data of its own; the server passes this policy (owner or admin, holder no longer a member).
 const locks=new LineLocks(d,{mayRelease:(holder,user)=>user==='project-owner'&&holder==='departed-user'});
 (root.get(0) as Y.XmlElement).removeAttribute('lockedBy');locks.enforce('project-owner');
 expect(lines(d)[0].owner,'project owner cannot release an orphaned lock').toBeUndefined();
});
