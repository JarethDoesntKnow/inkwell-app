import {test,expect,vi,afterEach} from 'vitest';
import * as Y from 'yjs';
import { createElement, patchElement, resolveElement } from '@inkwell/shared/modules/breakdown';
import {DocValidator} from '../../../../server/src/docValidators';
import {breakdownEdit,breakdownHistory} from './history';

afterEach(()=>vi.restoreAllMocks());
const clock=(t:number)=>vi.spyOn(Date,'now').mockReturnValue(t);
const copy=(src:Y.Doc)=>{const d=new Y.Doc();Y.applyUpdate(d,Y.encodeStateAsUpdate(src));return d;};
const sync=(...ds:Y.Doc[])=>{const us=ds.map(d=>Y.encodeStateAsUpdate(d));for(const d of ds)for(const u of us)Y.applyUpdate(d,u);};
const fields=(d:Y.Doc,id:string,f:string)=>{const out:[string,any][]=[];d.getMap<any>('elementFields').forEach((v,k)=>{if(k.startsWith(`${id}|${f}|`))out.push([k,v]);});return out;};
const permutations=(xs:number[]):number[][]=>xs.length?xs.flatMap((x,i)=>permutations(xs.filter((_,j)=>i!==j)).map(p=>[x,...p])):[[]];

test('QA22b a hostile editor pre-claiming every key (own and future suffix keys of others) cannot pin a value: a later write that saw it wins in every delivery order',()=>{
 const seed=new Y.Doc();clock(1_000);const id=createElement(seed,'props','Radio');
 const a=copy(seed),b=copy(seed),h=copy(seed);
 clock(2_000);patchElement(a,id,{name:'Radio',category:'props'},{notes:'A first'});sync(seed,a,b,h);
 // hostile: claim huge counters on every existing key and on suffix keys b would move to
 const fm=h.getMap<any>('elementFields'),huge='99999999999999999999';
 const claims:Record<string,string>={};for(const [k] of fields(h,id,'notes'))claims[k]=huge;
 for(let i=0;i<4;i++)claims[`${id}|notes|${b.clientID}${i?':'+i:''}`]=huge;
 for(let i=1;i<4;i++)fm.set(`${id}|notes|${b.clientID}:${i}`,{v:'decoy',t:huge,seen:{}});
 fm.set(`${id}|notes|${h.clientID}`,{v:'PINNED',t:huge,seen:claims,sup:{w:`${id}|notes|${b.clientID}`,t:huge},ancestors:Array.from({length:2000},(_,i)=>({w:`junk${i}`,t:'1'}))});
 const hu=Y.encodeStateAsUpdate(h);
 for(const d of [seed,a,b])Y.applyUpdate(d,hu);
 expect(resolveElement(b,id)?.notes).toBe('PINNED');
 clock(3_000);patchElement(b,id,{name:'Radio',category:'props'},{notes:'B after seeing pinned'});
 const written=fields(b,id,'notes').find(([,v])=>v.v==='B after seeing pinned')!;
 expect(Object.keys(written[1].seen).length,'seen bounded by the field\'s keys').toBeLessThanOrEqual(fields(b,id,'notes').length);
 for(const order of permutations([0,1,2])){
  const s=new Y.Doc();const parts=[Y.encodeStateAsUpdate(seed),hu,Y.encodeStateAsUpdate(b)]; // builder: `bu` was never defined; it is b's update
  for(const i of order){Y.applyUpdate(s,parts[i]);new DocValidator(s,'project').run();}
  expect(resolveElement(s,id)?.notes,`order ${order}`).toBe('B after seeing pinned');s.destroy();
 }
});

test('QA22b a clock that keeps stepping back: every later write still wins, on every copy, and storage keys stay bounded when the clock then runs forward',()=>{
 const seed=new Y.Doc();clock(1_000_000);const id=createElement(seed,'props','Radio');
 const a=copy(seed),b=copy(seed);
 let t=1_000_000;
 for(let i=0;i<6;i++){t-=10_000;clock(t);patchElement(a,id,{name:'Radio',category:'props'},{notes:`step back ${i}`});sync(a,b);expect(resolveElement(b,id)?.notes).toBe(`step back ${i}`);
  // the other copy writes after seeing it, with a correct clock
  clock(1_000_000+i);patchElement(b,id,{name:'Radio',category:'props'},{source:`b ${i}`});sync(a,b);expect(resolveElement(a,id)?.source).toBe(`b ${i}`);
 }
 const keysBefore=fields(a,id,'notes').length;
 for(let i=0;i<50;i++){t+=1_000;clock(t);patchElement(a,id,{name:'Radio',category:'props'},{notes:`forward ${i}`});sync(a,b);expect(resolveElement(b,id)?.notes).toBe(`forward ${i}`);}
 expect(fields(a,id,'notes').length,'running forward reuses a key').toBeLessThanOrEqual(keysBefore);
 // b (correct clock, far ahead) writes after seeing a's latest; then a (behind) writes after seeing b's: each wins
 clock(2_000_000);patchElement(b,id,{name:'Radio',category:'props'},{notes:'b ahead'});sync(a,b);expect(resolveElement(a,id)?.notes).toBe('b ahead');
 clock(t+1);patchElement(a,id,{name:'Radio',category:'props'},{notes:'a behind but later'});sync(a,b);
 for(const d of [a,b])expect(resolveElement(d,id)?.notes).toBe('a behind but later');
});

test('QA22b hostile seen/sup/ancestors shapes from an editor never crash readers or the validator, and an observed write still wins',()=>{
 const seed=new Y.Doc();clock(5_000);const id=createElement(seed,'props','Radio');
 const shapes:any[]=[null,1,'x',[1,2],{__proto__:{a:'1'}},JSON.parse('{"__proto__":"9","constructor":"9"}'),{a:{b:{c:'1'}}},{[`${id}|notes|1`]:-5},{[`${id}|notes|1`]:1e300},{[`${id}|notes|1`]:'1'.repeat(400)}];
 const h=copy(seed),fm=h.getMap<any>('elementFields');
 shapes.forEach((seen,i)=>fm.set(`${id}|notes|${900+i}`,{v:`h${i}`,t:String(6000+i),seen,sup:i%2?seen:{w:`${id}|notes|${901+i}`,t:String(6001+i)},ancestors:i%3?seen:[{w:`${id}|notes|${900+i}`,t:String(6000+i)}]}));
 const nested=new Y.Map();fm.set(`${id}|notes|999`,nested as any);nested.set('v','nested');nested.set('t','9999');
 const ym=new Y.Map();fm.set(`${id}|notes|998`,{v:'x',t:'1'} as any);
 void ym;
 const s=copy(h);new DocValidator(s,'project').run();
 expect(()=>resolveElement(s,id)).not.toThrow();
 clock(7_000);patchElement(s,id,{name:'Radio',category:'props'},{notes:'honest'});
 const r=copy(s);new DocValidator(r,'project').run();
 expect(resolveElement(r,id)?.notes).toBe('honest');
 const w=fields(r,id,'notes').find(([,v])=>v?.v==='honest')!;
 expect(JSON.stringify(w[1]).length).toBeLessThan(2000);
});

test('QA22b honest copies with skewed clocks: undoing a write and writing again after seeing everything must win, not revive an old fast-clock value',()=>{
 const T=1_700_000_000_000,H=3_600_000;
 const seed=new Y.Doc();clock(T);const id=createElement(seed,'props','Radio');
 const a=copy(seed),c=copy(seed),d=copy(seed);const all=[seed,a,c,d];
 const base={name:'Radio',category:'props'};
 clock(T+2*H);breakdownEdit(d,()=>patchElement(d,id,base,{notes:'D fast clock'}));sync(...all);
 clock(T);breakdownEdit(c,()=>patchElement(c,id,base,{notes:'C first'}));sync(...all);
 expect(resolveElement(a,id)?.notes).toBe('C first');
 clock(T+H);breakdownEdit(a,()=>patchElement(a,id,base,{notes:'A fast clock'}));sync(...all);
 expect(resolveElement(c,id)?.notes).toBe('A fast clock');
 clock(T+1);breakdownEdit(c,()=>patchElement(c,id,base,{notes:'C second'}));sync(...all);
 expect(resolveElement(a,id)?.notes).toBe('C second');
 breakdownHistory(a).undo();sync(...all);
 const afterUndo=resolveElement(a,id)?.notes;
 clock(T+5);breakdownEdit(a,()=>patchElement(a,id,base,{notes:'A after seeing everything'}));sync(...all);
 for(const x of all)expect(resolveElement(x,id)?.notes,`after undo the value was ${afterUndo}`).toBe('A after seeing everything');
});
