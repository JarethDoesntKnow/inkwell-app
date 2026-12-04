import { expect, test } from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import { DocValidator } from './docValidators.js';

const alice = { id: 'alice', name: 'Alice' }, bob = { id: 'bob', name: 'Bob' };
const message = { id: 'same', text: 'Identical payload', ts: 1 };

test('deleting any subset of identical chat payloads preserves every surviving item author', () => {
  fc.assert(fc.property(fc.array(fc.boolean(), { minLength: 1, maxLength: 30 }), removed => {
    const doc = new Y.Doc();
    const guard = new DocValidator(doc, 'chat');
    const arr = doc.getArray<any>('messages');
    const authors: string[] = [];
    removed.forEach((_, i) => {
      const user = i % 2 ? bob : alice;
      arr.push([{ ...message }]); guard.run(user); authors.push(user.id);
    });
    for (let i = removed.length - 1; i >= 0; i--) if (removed[i]) arr.delete(i, 1);
    guard.run(bob);
    expect(arr.toArray().map(m => m.author)).toEqual(authors.filter((_, i) => !removed[i]));
    doc.destroy();
  }), { numRuns: Number(process.env.FUZZ_RUNS || 100) });
});

for (const kind of ['chat', 'comments'] as const) test(`${kind} deletion and thread resolution require author or moderator`, () => {
  const doc = new Y.Doc();
  const guard = new DocValidator(doc, kind, { mayModerate: u => u.id === 'admin' });
  const write = () => kind === 'chat' ? doc.getArray('messages').push([{ ...message }])
    : doc.getMap('threads').set('t', { id: 't', messages: [{ ...message }], resolved: false });
  const remove = () => kind === 'chat' ? doc.getArray('messages').delete(0, 1) : doc.getMap('threads').delete('t');
  const read = () => kind === 'chat' ? doc.getArray('messages').toArray() : [...doc.getMap<any>('threads').values()].map(t => t.toJSON());
  write(); guard.run(alice);
  remove(); guard.run(bob);
  expect(read()).toHaveLength(1);
  expect((read()[0] as any).author).toBe('alice');
  if (kind === 'comments') {
    const threads = doc.getMap<any>('threads');
    threads.get('t').set('resolved', true); guard.run(bob);
    expect(threads.get('t').get('resolved')).toBe(false);
    threads.get('t').set('resolved', true); guard.run({ id: 'admin', name: 'Admin' });
    expect(threads.get('t').get('resolved')).toBe(true);
  }
  remove(); guard.run({ id: 'admin', name: 'Admin' }); expect(read()).toEqual([]);
  write(); guard.run(bob);
  expect((read()[0] as any).author).toBe('bob');
  doc.destroy();
});

test('identical comment replies keep their item authors through subset deletion, replay and reload', () => {
 fc.assert(fc.property(fc.array(fc.boolean(), {minLength:1,maxLength:20}), removed => {
  const doc = new Y.Doc(); let guard = new DocValidator(doc, 'comments');
  const threads = doc.getMap<any>('threads');
  const items = (m: Y.Map<any>) => m.get('t').get('messages') as Y.Array<any>;
  const authors: string[] = [];
  removed.forEach((_, i) => {
   const user = i % 2 ? bob : alice;
   if (!threads.has('t')) threads.set('t', {id:'t', messages:[{...message}]}); else items(threads).push([{...message}]);
   guard.run(user); authors.push(user.id);
  });
  const saved = threads.get('t').toJSON();
  doc.transact(() => { for (let i = removed.length - 1; i >= 0; i--) if (removed[i]) items(threads).delete(i, 1); }); guard.run(bob);
  expect(items(threads).toArray().map(m=>m.author)).toEqual(authors.filter((_,i)=>!removed[i]));
  items(threads).delete(0, items(threads).length); guard.run(alice);
  items(threads).push(saved.messages); guard.run(bob);
  expect(items(threads).toArray().every(m=>m.author==='bob')).toBe(true);
  const copy = new Y.Doc(); Y.applyUpdate(copy,Y.encodeStateAsUpdate(doc));
  guard = new DocValidator(copy,'comments');
  items(copy.getMap('threads')).push([{...message,text:'New words'}]);guard.run(alice);
  expect(items(copy.getMap('threads')).toArray().map(m=>m.author)).toEqual([...saved.messages.map(()=>'bob'),'alice']);
  copy.destroy();doc.destroy();
 }), {numRuns:Number(process.env.FUZZ_RUNS||100)});
});

test('repeated unauthorized subset deletion restores every chat entry in order', () => {
 fc.assert(fc.property(fc.array(fc.boolean(),{minLength:1,maxLength:15}), removed => {
  const doc=new Y.Doc(),guard=new DocValidator(doc,'chat',{mayModerate:()=>false});
  const arr=doc.getArray<any>('messages');
  removed.forEach((_,i)=>{arr.push([{...message,id:String(i)}]);guard.run(alice);});
  for(let round=0;round<3;round++) {
   for(let i=arr.length-1;i>=0;i--)if(removed[i])arr.delete(i,1);
   guard.run(bob);
   expect(arr.toArray().map(m=>[m.id,m.author])).toEqual(removed.map((_,i)=>[String(i),'alice']));
  }
  doc.destroy();
 }),{numRuns:Number(process.env.FUZZ_RUNS||100)});
});

test('legacy item authors survive loading even after their client ID is claimed', () => {
 const doc=new Y.Doc(),client=doc.clientID;
 doc.getArray('messages').push([{...message,author:'legacy',authorName:'Legacy'}]);
 const guard=new DocValidator(doc,'chat',{owners:new Map([[client,bob]])});
 expect(doc.getArray<any>('messages').get(0).author).toBe('legacy');
 doc.getArray('messages').push([{...message}]);guard.run(bob);
 expect(doc.getArray<any>('messages').toArray().map(m=>m.author)).toEqual(['legacy','bob']);
 doc.destroy();
});
