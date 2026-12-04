import { test, expect } from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import { createElement, patchElement, readElementRecord } from '@inkwell/shared/modules/breakdown';
import { DocValidator, validateDocument } from './docValidators.js';
import { jsonText } from './safeJson.js';

// B29/B45/B51: repair hostile neighbors without changing legitimate module content.
test('QA18c project validation preserves legitimate fields and notes through hostile neighbors, wire reload and repeated validation', () => {
  fc.assert(fc.property(fc.string({minLength:1,maxLength:200}), fc.string({maxLength:500}), (source, notes) => {
    const d = new Y.Doc();
    const id = createElement(d, 'props', 'QA18c lamp');
    patchElement(d,id,{name:'QA18c lamp',category:'props'},{source,notes});
    d.getText('bdnote:doc|scene').insert(0,notes);
    const before = readElementRecord(d,id);
    for (const map of ['elements','elementFields','breakdown','elementFormerNames']) {
      const nested = new Y.Map(); nested.set('bad',new Y.Text('hostile'));
      d.getMap(map).set('__proto__',nested);
      d.getMap(map).set('hostile',{v:12n, t:new Uint8Array([1,2])});
    }
    const fresh = new Y.Doc(); Y.applyUpdate(fresh,Y.encodeStateAsUpdate(d));
    const guard = new DocValidator(fresh,'project'); guard.run();
    expect(readElementRecord(fresh,id)).toEqual(before);
    expect(fresh.getText('bdnote:doc|scene').toString()).toBe(notes);
    const once=jsonText(fresh.getMap('elementFields'));
    guard.run(); expect(jsonText(fresh.getMap('elementFields'))).toBe(once);
    expect(()=>jsonText(fresh.getMap('breakdown'))).not.toThrow();
    d.destroy(); fresh.destroy();
  }),{numRuns:Number(process.env.FUZZ_RUNS||100)});
});
for(const kind of ['notes','mindmap','chat','comments'] as const) test(`QA18c ${kind} validation keeps legitimate markup and formula-like text verbatim`,()=>{
 const text='<img src=x onerror=alert(1)> =SUM(A1) __proto__ constructor ☃';
 const d=new Y.Doc();
 if(kind==='notes')d.getText('md').insert(0,text);
 if(kind==='mindmap')d.getMap('mind').set('nodes',{n:{id:'n',text,x:0,y:0}});
 if(kind==='chat')d.getArray('messages').push([{id:'m',text,author:'a',ts:1,mentions:[]}]);
 if(kind==='comments')d.getMap('threads').set('t',{id:'t',quote:text,messages:[{id:'m',text,author:'a',ts:1,mentions:[]}]});
 validateDocument(d,kind);
 const fresh=new Y.Doc();Y.applyUpdate(fresh,Y.encodeStateAsUpdate(d));validateDocument(fresh,kind);
 const actual=kind==='notes'?fresh.getText('md').toString():kind==='chat'?(fresh.getArray('messages').get(0) as any).text:kind==='mindmap'?(fresh.getMap('mind').get('nodes') as any).n.text:(fresh.getMap('threads').get('t') as any).messages[0].text;
 expect(actual).toBe(text);d.destroy();fresh.destroy();
});
