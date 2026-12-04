import {test,expect} from 'vitest';
import * as Y from 'yjs';
import fc from 'fast-check';
import { createElement, patchElement, removeElement, resolveElement, elementRecordsById } from '@inkwell/shared/modules/breakdown';
import {validateDocument} from './docValidators.js';

// builder: literal op kinds (`as const`) so TypeScript narrows each op by `k`
const op=fc.oneof(
 fc.record({k:fc.constant('rename' as const),to:fc.constantFrom('Lantern','Lamp','Torch')}),
 fc.record({k:fc.constant('notes' as const),v:fc.constantFrom('n1','n2','n3')}),
 fc.record({k:fc.constant('delete' as const)}),
 fc.record({k:fc.constant('create' as const),name:fc.constantFrom('Lamp','Lantern')}),
);
const sync=(a:Y.Doc,b:Y.Doc)=>{Y.applyUpdate(b,Y.encodeStateAsUpdate(a,Y.encodeStateVector(b)));Y.applyUpdate(a,Y.encodeStateAsUpdate(b,Y.encodeStateVector(a)));};

test('QA21b offline renames, field edits, deletions and re-creations from three copies converge, keep deleted identities dead and never move stale edits onto a new element',()=>{
 fc.assert(fc.property(fc.array(fc.array(op,{maxLength:4}),{minLength:3,maxLength:3}),fc.array(fc.integer({min:0,max:2}),{minLength:3,maxLength:6}),fc.boolean(),(plans,order,validateEach)=>{
  const server=new Y.Doc();const X=createElement(server,'props','Lamp');
  patchElement(server,X,{name:'Lamp',category:'props'},{notes:'base'});
  const copies=plans.map(()=>{const d=new Y.Doc();Y.applyUpdate(d,Y.encodeStateAsUpdate(server));return d;});
  const deletedBy=new Set<string>(),staleNotes=new Map<string,string>(),created:string[]=[];
  plans.forEach((plan,i)=>{const d=copies[i];for(const o of plan){
   const cur=resolveElement(d,X);
   if(o.k==='rename'&&cur)patchElement(d,X,{name:cur.name,category:'props'},{name:o.to});
   if(o.k==='notes'&&cur){const tag=`stale-${i}-${o.v}`;patchElement(d,X,{name:cur.name,category:'props'},{notes:tag});staleNotes.set(tag,X);}
   if(o.k==='delete'&&cur){removeElement(d,X);deletedBy.add(X);}
   if(o.k==='create')created.push(createElement(d,'props',o.name));
  }});
  for(const i of order){sync(copies[i],server);if(validateEach)validateDocument(server,'project');}
  for(const c of copies)sync(c,server);validateDocument(server,'project');for(const c of copies)sync(c,server);
  const view=(d:Y.Doc)=>JSON.stringify(Object.values(elementRecordsById(d)).sort((a,b)=>a.id!.localeCompare(b.id!)));
  for(const c of copies)expect(view(c)).toBe(view(server));
  const all=elementRecordsById(server);
  if(deletedBy.size){expect(resolveElement(server,X)).toBeUndefined();expect(all[X]).toBeUndefined();}
  for(const r of Object.values(all)){
   if(r.id!==X&&r.notes)expect(staleNotes.get(r.notes),`stale edit to ${X} reached ${r.id}`).toBeUndefined();
  }
  for(const id of created)if(id!==X)expect(id).not.toBe(X);
  // a fresh copy loaded from the server wire agrees
  const fresh=new Y.Doc();Y.applyUpdate(fresh,Y.encodeStateAsUpdate(server));validateDocument(fresh,'project');expect(view(fresh)).toBe(view(server));
 }),{numRuns:Number(process.env.FUZZ_RUNS||300)});
});

test('QA21b names stay unique per category after concurrent renames onto the same name',()=>{
 const s=new Y.Doc();const a=createElement(s,'props','Lamp'),b=createElement(s,'props','Torch');
 const c1=new Y.Doc(),c2=new Y.Doc();Y.applyUpdate(c1,Y.encodeStateAsUpdate(s));Y.applyUpdate(c2,Y.encodeStateAsUpdate(s));
 patchElement(c1,a,{name:'Lamp',category:'props'},{name:'Lantern'});
 patchElement(c2,b,{name:'Torch',category:'props'},{name:'Lantern'});
 sync(c1,s);sync(c2,s);sync(c1,s);validateDocument(s,'project');
 const names=Object.values(elementRecordsById(s)).map(r=>r.name);
 expect(new Set(names).size).toBe(names.length);
 expect(names).toContain('Lantern');
});
