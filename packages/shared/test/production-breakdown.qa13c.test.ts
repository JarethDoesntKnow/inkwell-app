import {test,expect} from 'vitest';
import * as Y from 'yjs';
import {LineLocks} from '../../../apps/server/src/lineLocks.js';
import { ydocToScript } from '@inkwell/shared/kernel';

test('QA13c nested Yjs attribute on newly locked line remains snapshotable',()=>{
 const d=new Y.Doc(); const line=new Y.XmlElement('line');line.setAttribute('id','protected');line.insert(0,[new Y.XmlText('Protected')]);d.getXmlFragment('prosemirror').insert(0,[line]);const locks=new LineLocks(d);
 const attr=new Y.Map();attr.set('toJSON',null);line.setAttribute('custom',attr as any);line.setAttribute('lockedBy','alice');
 expect(()=>locks.enforce('alice')).not.toThrow();
 line.delete(0,line.length);line.insert(0,[new Y.XmlText('BYPASS')]);locks.enforce('bob');expect(ydocToScript(d).blocks[0]).toMatchObject({runs:[{text:'Protected'}]});
});

test('QA13c wire round trip with arbitrary nested shared attributes permits lock snapshots',async()=>{
 const fc=await import('fast-check');
 fc.assert(fc.property(fc.integer({min:0,max:3}),fc.jsonValue(),(kind,value)=>{
 const source=new Y.Doc();const line=new Y.XmlElement('line');line.setAttribute('id','protected');line.setAttribute('lockedBy','alice');line.insert(0,[new Y.XmlText('Protected')]);source.getXmlFragment('prosemirror').insert(0,[line]);
 const attr=kind===0?new Y.Map():kind===1?new Y.Array():kind===2?new Y.Text('nested'):new Y.XmlElement('nested');
 if(attr instanceof Y.Map)attr.set('value',value);if(attr instanceof Y.Array)attr.insert(0,[value]);line.setAttribute('custom',attr as any);
 const target=new Y.Doc();Y.applyUpdate(target,Y.encodeStateAsUpdate(source));expect(()=>new LineLocks(target)).not.toThrow();source.destroy();target.destroy();
 }),{numRuns:Number(process.env.FUZZ_RUNS||100)});
});
