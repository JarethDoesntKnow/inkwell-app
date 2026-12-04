import { test, expect } from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import { createElement, patchElement, resolveElement } from '@inkwell/shared/modules/breakdown';
import { validateDocument } from '../../../apps/server/src/docValidators.js';

test('QA19c malformed causal context preserves neighbors and an observed successor through validation and reload', () => {
  fc.assert(fc.property(fc.jsonValue(), fc.array(fc.jsonValue(), {maxLength: 40}), (sup, ancestors) => {
    const d = new Y.Doc();
    const id = createElement(d, 'props', 'Lamp');
    const other = createElement(d, 'props', 'Other');
    patchElement(d, id, {name:'Lamp',category:'props'}, {source:'HONEST_SOURCE', notes:'before'});
    patchElement(d, other, {name:'Other',category:'props'}, {notes:'HONEST_NEIGHBOR'});
    const fields = d.getMap('elementFields');
    fields.set(`${id}|notes|999`, {v:'untrusted text', t:'9'.repeat(1000), sup, ancestors});
    validateDocument(d, 'project');
    patchElement(d, id, {name:'Lamp',category:'props'}, {notes:'OBSERVED_SUCCESSOR'});
    const before = JSON.stringify(fields.toJSON());
    validateDocument(d, 'project'); validateDocument(d, 'project');
    expect(JSON.stringify(fields.toJSON())).toBe(before);
    const fresh = new Y.Doc();
    Y.applyUpdate(fresh, Y.encodeStateAsUpdate(d)); validateDocument(fresh, 'project');
    expect(resolveElement(fresh,id)?.notes).toBe('OBSERVED_SUCCESSOR');
    expect(resolveElement(fresh,id)?.source).toBe('HONEST_SOURCE');
    expect(resolveElement(fresh,other)?.notes).toBe('HONEST_NEIGHBOR');
    d.destroy(); fresh.destroy();
  }), {numRuns:Number(process.env.FUZZ_RUNS || 200)});
});

test('QA19c broad ancestry containing cross-element pointers cannot hide unrelated fields', () => {
  const d = new Y.Doc();
  const id = createElement(d,'props','Lamp'), other = createElement(d,'props','Other');
  const fields = d.getMap('elementFields');
  const honest = `${other}|notes|1`;
  fields.set(honest,{v:'HONEST_NEIGHBOR',t:'10'});
  fields.set(`${id}|notes|2`,{v:'HOSTILE',t:'11',ancestors:Array.from({length:50000},(_,i)=>({w:i%2?honest:`${id}|status|${i}`,t:'10'}))});
  const start = performance.now();
  validateDocument(d,'project');
  expect(resolveElement(d,other)?.notes).toBe('HONEST_NEIGHBOR');
  expect(resolveElement(d,id)?.notes).toBe('HOSTILE');
  expect(performance.now()-start).toBeLessThan(2000);
  d.destroy();
});
