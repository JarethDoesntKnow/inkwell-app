import { expect, test } from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import { createElement, patchElement, removeElement, resolveElement, elementRecordsById, addManualItem, readSceneRecords, scriptWithElementNames, collectProduction, withProduction, takeProduction, restoreProduction, elementKey } from '@inkwell/shared/modules/breakdown';
import { parseFountain, writeJson, parseJson } from '@inkwell/shared/modules/transfer';
import { writeFdx, parseFdx } from '@inkwell/shared/modules/transfer';
import { type ScriptDoc } from '@inkwell/shared/kernel';

const numRuns = Number(process.env.FUZZ_RUNS || 100);
const NAMES = ['Alpha', 'Bravo', 'Charlie', 'Delta'];

type Op = { kind: 'create' | 'rename' | 'remove'; name: number; target: number };
const op = fc.record({ kind: fc.constantFrom<Op['kind']>('create', 'create', 'rename', 'remove'), name: fc.nat(NAMES.length - 1), target: fc.nat(20) });

/** A project after random creations, renames (to free names only), deletions and name reuse. Each live element's notes name it. */
function build(ops: Op[]) {
  const p = new Y.Doc();
  for (const o of ops) {
    const live = Object.values(elementRecordsById(p));
    const name = NAMES[o.name];
    const taken = live.some((r) => elementKey(r.category, r.name) === elementKey('props', name));
    if (o.kind === 'create' && !taken) createElement(p, 'props', name);
    if (o.kind === 'rename' && live.length && !taken) {
      const r = live[o.target % live.length];
      patchElement(p, r.id!, r, { name });
    }
    if (o.kind === 'remove' && live.length) removeElement(p, live[o.target % live.length].id!);
  }
  const live = Object.values(elementRecordsById(p));
  for (const r of live) patchElement(p, r.id!, r, { notes: 'record ' + r.id });
  const doc = parseFountain('INT. ROOM - DAY\n\nObjects.');
  doc.meta.tags = live.map((r, i) => ({ id: 't' + i, name: r.name, category: 'props', elementId: r.id, element: true, color: '' }));
  const line = doc.blocks[1];
  if (line.kind === 'line') line.runs = live.map((_, i) => ({ text: 'object ', tags: ['t' + i] }));
  for (const r of live) addManualItem(p, 'd', doc.blocks[0].id, { category: 'props', name: r.name, elementId: r.id });
  return { p, doc, live };
}

function roundTrip(p: Y.Doc, doc: ScriptDoc, format: 'json' | 'fdx', target: Y.Doc) {
  const file = (format === 'json' ? writeJson : writeFdx)(withProduction(scriptWithElementNames(p, doc), collectProduction(p, 'd', doc)));
  const back = (format === 'json' ? parseJson : parseFdx)(file);
  restoreProduction(target, 'copy', back, takeProduction(back));
  return back;
}

/** Notes of the element every tag and every item of the imported copy points at. */
function attribution(q: Y.Doc, back: ScriptDoc) {
  const tags = (back.meta.tags || []).map((t) => resolveElement(q, t.elementId!)?.notes);
  const items = (readSceneRecords(q, 'copy')[back.blocks[0].id]?.items || []).map((i) => resolveElement(q, i.elementId!)?.notes).sort();
  return { tags, items };
}

for (const format of ['json', 'fdx'] as const) {
  test(`portable round trip keeps every tag and item on its element after renames, reuse and deletion: ${format}`, () => {
    fc.assert(
      fc.property(fc.array(op, { minLength: 1, maxLength: 14 }), (ops) => {
        const { p, doc, live } = build(ops);
        const want = live.map((r) => 'record ' + r.id);
        // a fresh project
        const fresh = new Y.Doc();
        const back = roundTrip(p, doc, format, fresh);
        expect(attribution(fresh, back)).toEqual({ tags: want, items: [...want].sort() });
        expect(scriptWithElementNames(fresh, back).meta.tags!.map((t) => t.name)).toEqual(live.map((r) => r.name));
        // back into the project it came from: nothing new, same identities
        const before = Object.keys(elementRecordsById(p)).sort();
        const again = roundTrip(p, doc, format, p);
        expect(Object.keys(elementRecordsById(p)).sort()).toEqual(before);
        expect(again.meta.tags!.map((t) => t.elementId)).toEqual(live.map((r) => r.id));
        // a project that gave the same identities to other elements (renamed away from the names)
        const other = new Y.Doc();
        for (const name of NAMES) {
          const id = createElement(other, 'props', name);
          patchElement(other, id, { name, category: 'props' }, { name: 'Other ' + name, notes: 'theirs' });
        }
        // and one of them deleted there: its identity stays used
        removeElement(other, elementKey('props', 'delta'));
        const theirs = elementRecordsById(other);
        const crossed = roundTrip(p, doc, format, other);
        expect(attribution(other, crossed)).toEqual({ tags: want, items: [...want].sort() });
        for (const [id, r] of Object.entries(theirs)) expect(elementRecordsById(other)[id]).toMatchObject({ name: r.name, notes: 'theirs' });
      }),
      { numRuns },
    );
  });

  test(`portable import into a project with the same names uses its elements and keeps its records: ${format}`, () => {
    fc.assert(
      fc.property(fc.array(op, { minLength: 1, maxLength: 14 }), (ops) => {
        const { p, doc, live } = build(ops);
        const q = new Y.Doc();
        for (const r of live) patchElement(q, createElement(q, 'props', r.name), { name: r.name, category: 'props' }, { notes: 'target ' + r.name });
        const count = Object.keys(elementRecordsById(q)).length;
        const back = roundTrip(p, doc, format, q);
        expect(Object.keys(elementRecordsById(q))).toHaveLength(count);
        expect(attribution(q, back).tags).toEqual(live.map((r) => 'target ' + r.name));
      }),
      { numRuns },
    );
  });
}

test('stale and offline writes to a deleted identity never reach a re-created element', () => {
  const merge = (a: Y.Doc, b: Y.Doc) => {
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  };
  fc.assert(
    fc.property(fc.array(fc.record({ step: fc.constantFrom('recreate', 'stale', 'sync', 'offlineRecreate'), pick: fc.nat(5), notes: fc.string({ maxLength: 8 }) }), { maxLength: 20 }), (steps) => {
      const a = new Y.Doc(), b = new Y.Doc();
      let current = createElement(a, 'props', 'Kettle');
      merge(a, b);
      const given = new Set([current]);
      const deleted = new Set<string>();
      for (const { step, pick, notes } of steps) {
        if (step === 'recreate') {
          for (const r of Object.values(elementRecordsById(a))) {
            removeElement(a, r.id!);
            deleted.add(r.id!);
          }
          current = createElement(a, 'props', 'Kettle');
          // never an identity given out before
          expect(given.has(current)).toBe(false);
          given.add(current);
        } else if (step === 'offlineRecreate') {
          for (const r of Object.values(elementRecordsById(b))) removeElement(b, r.id!);
          const id = createElement(b, 'props', 'Kettle');
          expect(given.has(id)).toBe(false);
        } else if (step === 'stale') {
          // b writes to an element it knows, which a may have deleted since
          const known = Object.keys(elementRecordsById(b));
          if (!known.length) continue;
          const id = known[pick % known.length];
          patchElement(b, id, { name: 'Kettle', category: 'props' }, { notes: (deleted.has(id) ? 'stale ' : 'live ') + notes });
        } else merge(a, b);
      }
      merge(a, b);
      for (const r of Object.values(elementRecordsById(a))) {
        expect(deleted.has(r.id!)).toBe(false);
        expect(r.notes || '').not.toMatch(/^stale /);
      }
      // a write by identity to a deleted element does nothing, even by someone who saw it go
      for (const id of deleted) patchElement(a, id, { name: 'Kettle', category: 'props' }, { notes: 'stale after' });
      for (const r of Object.values(elementRecordsById(a))) expect(r.notes || '').not.toMatch(/^stale /);
    }),
    { numRuns },
  );
});

test('stale tag identities stay unattached after name reuse and replacement renames',()=>{
 fc.assert(fc.property(fc.array(fc.string({minLength:1,maxLength:25}).filter(s=>!!s.trim()),{minLength:1,maxLength:15}),names=>{
  const p=new Y.Doc();
  for(const name of names){
   const id=createElement(p,'props','Alpha');
   const script=parseFountain('INT. ROOM - DAY\n\nAlpha waits.');
   script.meta.tags=[{id:'t',element:true,color:'#fff',category:'props',name:'Alpha',elementId:id}];
   const line=script.blocks[1];
   if(line.kind==='line')line.runs=[{text:'Alpha waits.',tags:['t']}];
   removeElement(p,id);
   const replacement=createElement(p,'props','Alpha');
   patchElement(p,replacement,{name:'Alpha',category:'props'},{name:name.trim()});
   expect(scriptWithElementNames(p,script).meta.tags![0].name).toBe('Alpha');
   const saved=withProduction(scriptWithElementNames(p,script),collectProduction(p,'d',script));
   expect(Object.values(saved.meta.production?.elements || {}).some(r=>r.id===replacement)).toBe(false);
   for(const back of [parseJson(writeJson(saved)),parseFdx(writeFdx(saved))]) {
    expect(back.meta.tags![0].name).toBe('Alpha');
    expect(back.meta.tags![0].elementId).toBe(id);
   }
   removeElement(p,replacement);
  }
  p.destroy();
 }),{numRuns});
});
