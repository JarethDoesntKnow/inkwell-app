import {test,expect} from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import {LineLocks} from '../../../apps/server/src/lineLocks.js';
import { ydocToScript } from '@inkwell/shared/kernel';
import { exportText } from '@inkwell/shared/modules/transfer';
test('QA14c wire text embeds and malformed formatting marks heal and preserve ordinary text',()=>{
 fc.assert(fc.property(fc.jsonValue(),fc.constantFrom('bold','tag','rev','del','constructor','toJSON','__proto__'),(value,key)=>{
 const source=new Y.Doc();const line=new Y.XmlElement('line');line.setAttribute('id','line');line.setAttribute('type','action');const text=new Y.XmlText('Keep');line.insert(0,[text]);source.getXmlFragment('prosemirror').insert(0,[line]);text.format(0,4,{[key]:value});text.insertEmbed(2,{bad:value});
 const wire=new Y.Doc();Y.applyUpdate(wire,Y.encodeStateAsUpdate(source));new LineLocks(wire);const reloaded=new Y.Doc();Y.applyUpdate(reloaded,Y.encodeStateAsUpdate(wire));new LineLocks(reloaded);
 const script=ydocToScript(reloaded);expect(script.blocks[0]).toMatchObject({runs:expect.any(Array)});expect(JSON.stringify(script.blocks)).toContain('Keep');for(const f of ['json','fdx','html','rtf','txt','csv','fountain'] as const)expect(typeof exportText(script,f)).toBe('string');source.destroy();wire.destroy();reloaded.destroy();
 }),{numRuns:Number(process.env.FUZZ_RUNS||300)});
});

function scriptDoc(){const d=new Y.Doc();const lines=['Head','Body'].map((text,i)=>{const l=new Y.XmlElement('line');l.setAttribute('id',`l${i}`);l.setAttribute('type',i?'action':'scene');l.insert(0,[new Y.XmlText(text)]);return l;});d.getXmlFragment('prosemirror').insert(0,lines);return d;}
const own=(n:Y.XmlElement)=>[...((n as any)._map as Map<string,any>).entries()].filter(([,item])=>!item.deleted).map(([k])=>k);
test('QA14c B49 the schema guard removes a __proto__ attribute holding a nested Yjs type or an object',()=>{
 for(const value of [()=>{const m=new Y.Map();m.set('x',new Y.Text('nested'));return m;},()=>new Y.XmlText('x'),()=>({type:'scene',lockedBy:{a:1}}),()=>new Y.Doc()]){
  const d=scriptDoc();(d.getXmlFragment('prosemirror').get(0) as Y.XmlElement).setAttribute('__proto__',value() as any);
  const wire=new Y.Doc();Y.applyUpdate(wire,Y.encodeStateAsUpdate(d));new LineLocks(wire);
  const line=wire.getXmlFragment('prosemirror').get(0) as Y.XmlElement;
  expect(own(line),'the guard must leave only plain attributes').not.toContain('__proto__');
  expect(Object.getPrototypeOf(line.getAttributes())).toBe(Object.prototype);
 }
});
test('QA14c B49 the schema guard removes a __proto__ formatting attribute (an inherited unknown mark)',()=>{
 const d=scriptDoc();const text=(d.getXmlFragment('prosemirror').get(1) as Y.XmlElement).get(0) as Y.XmlText;text.format(0,2,{['__proto__']:{nosuchmark:{},tag:{id:{deep:1}}}} as any);
 const wire=new Y.Doc();Y.applyUpdate(wire,Y.encodeStateAsUpdate(d));new LineLocks(wire);
 const delta=((wire.getXmlFragment('prosemirror').get(1) as Y.XmlElement).get(0) as Y.XmlText).toDelta() as {attributes?:object}[];
 const inherited=delta.flatMap(r=>{const out:string[]=[];for(const k in r.attributes||{})out.push(k);return out;});
 expect(inherited,'what y-prosemirror turns into marks (for..in)').toEqual([]);
});
test('QA14c B37 a non-owner cannot change a locked line through a __proto__ attribute',()=>{
 const d=scriptDoc();const line=d.getXmlFragment('prosemirror').get(0) as Y.XmlElement;line.setAttribute('lockedBy','alice');const locks=new LineLocks(d);
 line.setAttribute('__proto__',{color:'red',omitted:true,sceneNumber:'99X'} as any);locks.enforce('bob');
 expect(own(line)).not.toContain('__proto__');expect((line.getAttributes() as any).omitted).toBeUndefined();
});
test('QA14c hostile prototype keys in a carried breakdown import cleanly and pollute nothing',async()=>{
 const {importFile,exportText:ex}=await import('@inkwell/shared/modules/transfer');const {takeProduction,restoreProduction}=await import('@inkwell/shared/modules/breakdown');
 const keys=['__proto__','constructor','toString','hasOwnProperty','valueOf','prototype'];
 const elements:Record<string,unknown>={};for(const k of keys)elements[k]={id:k,origin:k,name:k,category:k,status:{toString:1},notes:[k],formerNames:{[k]:k}};
 const file={app:'inkwell',version:1,meta:{title:'X',tags:keys.map(k=>({id:k,name:k,category:k,elementId:k})),production:{version:1,scenes:[{scene:0,items:keys.map(k=>({elementId:k,name:k,category:k,key:k})),notes:{toString:null}}],elements,formerNames:keys.map(k=>({id:k,key:k,t:1,name:k})),characters:keys.map(k=>({id:k,name:k})),locations:keys.map(k=>({id:k,name:k})),removed:keys.map(k=>({sceneId:k,items:[{elementId:k,name:k}],notes:k}))}},blocks:[{kind:'line',id:'s',type:'scene',runs:[{text:'INT. ROOM - DAY'}]},{kind:'line',id:'a',type:'action',runs:[{text:'Prop',tags:keys}]}]};
 const raw=JSON.stringify(file).replace('"elements":{','"elements":{"__proto__":{"id":"p","name":"POLLUTE","polluted":1},');
 const script=importFile('hostile.json',new TextEncoder().encode(raw));const production=takeProduction(script);const project=new Y.Doc();
 expect(()=>restoreProduction(project,'doc1',script,production)).not.toThrow();
 expect(({} as any).polluted).toBeUndefined();expect(({} as any).name).toBeUndefined();
 for(const f of ['json','fdx','html','rtf','txt','csv','fountain'] as const)expect(typeof ex(script,f)).toBe('string');
});
