import { test, expect, vi, afterEach } from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import { createElement, patchElement, elementRecordsById, ELEMENT_FIELDS_MAP } from '@inkwell/shared/modules/breakdown';
import { breakdownHistory } from './history';

const RUNS = Number((globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.FUZZ_RUNS || 150);
afterEach(() => vi.restoreAllMocks());
const at = (t: number) => vi.spyOn(Date, 'now').mockReturnValue(t);
const read = (d: Y.Doc, id: string) => elementRecordsById(d)[id]?.notes;
const sync = (a: Y.Doc, b: Y.Doc) => { const x = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b)), y = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a)); Y.applyUpdate(b, x); Y.applyUpdate(a, y); };
const syncAll = (ds: Y.Doc[]) => { for (let i = 0; i < 2; i++) for (const a of ds) for (const b of ds) if (a !== b) sync(a, b); };
const write = (d: Y.Doc, id: string, v: string) => breakdownHistory(d).edit(d, () => patchElement(d, id, { name: 'Lamp', category: 'props' }, { notes: v }));
const fieldEntries = (d: Y.Doc, id: string) => [...d.getMap<any>(ELEMENT_FIELDS_MAP).entries()].filter(([k]) => k.startsWith(id + '|notes'));

function setup(legacy: boolean) {
  const a = new Y.Doc(); a.clientID = 11;
  at(1_000_000);
  const id = createElement(a, 'props', 'Lamp');
  if (legacy) {
    // entries from older builds: a plain string, a `sup` chain and a runaway twenty-digit counter
    a.getMap(ELEMENT_FIELDS_MAP).set(`${id}|notes`, 'legacy plain');
    a.getMap(ELEMENT_FIELDS_MAP).set(`${id}|notes|77`, { v: 'legacy sup', t: '900000', sup: { w: `${id}|notes`, t: '0' } });
    a.getMap(ELEMENT_FIELDS_MAP).set(`${id}|notes|78`, { v: 'legacy runaway', t: '99999999999999999999', ancestors: [{ w: `${id}|notes|77`, t: '900000' }] });
  }
  const ds = [a, new Y.Doc(), new Y.Doc()];
  ds[1].clientID = 22; ds[2].clientID = 33;
  syncAll(ds);
  return { ds, id };
}

const op = fc.oneof(
  fc.record({ k: fc.constant('write' as const), r: fc.integer({ min: 0, max: 2 }), dt: fc.integer({ min: -500_000, max: 500_000 }) }),
  fc.record({ k: fc.constant('sync' as const), r: fc.integer({ min: 0, max: 2 }), s: fc.integer({ min: 0, max: 2 }) }),
  fc.record({ k: fc.constant('undo' as const), r: fc.integer({ min: 0, max: 2 }) }),
  fc.record({ k: fc.constant('redo' as const), r: fc.integer({ min: 0, max: 2 }) }),
);

// B24/B34/B57/B69/B74: random writes with clocks stepping back and forward, partial syncs, undo/redo,
// legacy entries mixed in. Observed writes win locally and, after a full sync, everywhere; copies converge;
// every write's `seen` names only keys the field has.
test('QA22a field ordering with undo/redo, clock steps and legacy entries', () => {
  fc.assert(fc.property(fc.boolean(), fc.array(op, { minLength: 1, maxLength: 40 }), (legacy, ops) => {
    const { ds, id } = setup(legacy);
    const clocks = [2_000_000, 2_000_000, 2_000_000];
    let n = 0;
    for (const o of ops) {
      const d = ds[o.r];
      if (o.k === 'write') {
        clocks[o.r] = Math.max(1, clocks[o.r] + o.dt);
        at(clocks[o.r]);
        const v = `v${n++}`;
        write(d, id, v);
        expect(read(d, id)).toBe(v); // a write beats everything its copy has seen
      } else if (o.k === 'sync') {
        if (o.r !== o.s) sync(ds[o.r], ds[o.s]);
      } else if (o.k === 'undo') breakdownHistory(d).undo();
      else breakdownHistory(d).redo();
    }
    syncAll(ds);
    const v = read(ds[0], id);
    for (const d of ds) expect(read(d, id)).toBe(v);
    // a write made after a full sync wins on every copy, whatever the clocks
    for (const r of [0, 1, 2]) {
      at(500); // a slow clock
      write(ds[r], id, `final${r}`);
      syncAll(ds);
      for (const d of ds) expect(read(d, id)).toBe(`final${r}`);
    }
    const entries = fieldEntries(ds[0], id), keys = new Set(entries.map(([k]) => k));
    for (const [, e] of entries) if (e && typeof e === 'object' && e.seen) for (const k of Object.keys(e.seen)) expect(keys.has(k)).toBe(true);
  }), { numRuns: RUNS });
});

// B35/B23: on one copy with no remote edits, undo of a field edit brings back the previous value and redo the new one,
// whatever the clock did in between
test('QA22a undo/redo of a field edit on one copy with a clock stepping back', () => {
  fc.assert(fc.property(fc.array(fc.integer({ min: -300_000, max: 300_000 }), { minLength: 2, maxLength: 8 }), (dts) => {
    const { ds, id } = setup(false);
    const d = ds[0];
    let clock = 2_000_000;
    const values: string[] = [];
    dts.forEach((dt, i) => { clock = Math.max(1, clock + dt); at(clock); write(d, id, `w${i}`); values.push(`w${i}`); });
    for (let i = values.length - 1; i > 0; i--) { breakdownHistory(d).undo(); expect(read(d, id)).toBe(values[i - 1]); }
    for (let i = 1; i < values.length; i++) { breakdownHistory(d).redo(); expect(read(d, id)).toBe(values[i]); }
  }), { numRuns: RUNS });
});

// B74: a field's storage grows with the copies that wrote it, never with how many writes one copy made
test('QA22a field storage stays bounded over many writes and sessions', () => {
  const { ds, id } = setup(true);
  const [a, b] = ds;
  let clock = 3_000_000;
  for (let i = 0; i < 400; i++) {
    clock += i === 200 ? -50_000 : 1000; // one clock correction backwards
    const d = i % 2 ? a : b;
    at(clock + (d === a ? 600_000 : -600_000)); // the two copies' clocks are ten minutes apart each way
    write(d, id, `x${i}`);
    sync(a, b);
  }
  const keys = fieldEntries(a, id).length;
  const biggest = Math.max(...fieldEntries(a, id).map(([, e]) => Object.keys(e?.seen || {}).length));
  console.log('QA22a keys', keys, 'largest seen', biggest);
  expect(read(a, id)).toBe('x399');
  expect(keys).toBeLessThanOrEqual(8);
});

// sessions: every page load is a new Yjs client id; storage per field grows with each session that edits it
test('QA22a field storage across many editing sessions', () => {
  const { ds, id } = setup(false);
  const server = ds[0];
  let clock = 3_000_000;
  for (let i = 0; i < 300; i++) {
    const s = new Y.Doc(); s.clientID = 1000 + i;
    Y.applyUpdate(s, Y.encodeStateAsUpdate(server));
    at(clock += 1000);
    write(s, id, `s${i}`);
    Y.applyUpdate(server, Y.encodeStateAsUpdate(s));
  }
  const entries = fieldEntries(server, id);
  const last = entries.find(([, e]) => e?.v === 's299')![1];
  console.log('QA22a last write bytes', JSON.stringify(last).length);
  const total = entries.reduce((n, [, e]) => n + Object.keys(e?.seen || {}).length, 0);
  console.log('QA22a sessions keys', entries.length, 'total seen entries', total, 'bytes', Y.encodeStateAsUpdate(server).length);
  expect(read(server, id)).toBe('s299');
  // B74: a write's size must not grow with the edit history (here: with how many sessions edited the field)
  expect(Object.keys(last.seen || {}).length).toBeLessThan(50);
});

// Reproduction (B34/B57/B69): an undo deletes the writer's storage key; another entry's `seen` mark for that key is
// then ignored, and comes back into force against the writer's next write if its clock is at or below the undone one.
test('QA22a an edit made after undo and a clock correction still beats what its writer saw', () => {
  const { ds, id } = setup(false);
  const [a, b] = ds;
  const T = 1_800_000_000_000;
  at(T); write(a, id, 'first by A');
  sync(a, b);
  at(T + 5000); write(b, id, 'edit by B');
  sync(a, b);
  breakdownHistory(a).undo(); // A undoes its own earlier edit; B's edit stays
  sync(a, b);
  expect(read(a, id)).toBe('edit by B');
  at(T - 20_000); // A's clock is corrected back 30 s
  write(a, id, 'later edit by A');
  expect(read(a, id)).toBe('later edit by A'); // A saw B's edit and wrote after it
  sync(a, b);
  expect(read(b, id)).toBe('later edit by A');
});

// Same random schedule, but every copy's clock only moves forward: isolates any failure that needs a clock step back
test('QA22a field ordering with undo/redo and forward-only clocks', () => {
  fc.assert(fc.property(fc.array(op, { minLength: 1, maxLength: 40 }), fc.boolean(), (ops, legacy) => {
    const { ds, id } = setup(legacy);
    let clock = 2_000_000, n = 0;
    for (const o of ops) {
      const d = ds[o.r];
      at(clock += 1 + Math.abs(o.k === 'write' ? o.dt % 1000 : 0));
      if (o.k === 'write') { const v = `v${n++}`; write(d, id, v); expect(read(d, id)).toBe(v); }
      else if (o.k === 'sync') { if (o.r !== o.s) sync(ds[o.r], ds[o.s]); }
      else if (o.k === 'undo') breakdownHistory(d).undo();
      else breakdownHistory(d).redo();
    }
    syncAll(ds);
    const v = read(ds[0], id);
    for (const d of ds) expect(read(d, id)).toBe(v);
    for (const r of [0, 1, 2]) {
      at(clock += 1);
      write(ds[r], id, `final${r}`);
      syncAll(ds);
      for (const d of ds) expect(read(d, id)).toBe(`final${r}`);
    }
  }), { numRuns: RUNS });
});

// Same schedule as the first property without undo/redo: clocks stepping back, partial syncs, legacy entries
test('QA22a field ordering with clock steps and legacy entries (no undo)', () => {
  const noUndo = op.filter((o) => o.k === 'write' || o.k === 'sync');
  fc.assert(fc.property(fc.boolean(), fc.array(noUndo, { minLength: 1, maxLength: 40 }), (legacy, ops) => {
    const { ds, id } = setup(legacy);
    const clocks = [2_000_000, 2_000_000, 2_000_000];
    let n = 0;
    for (const o of ops) {
      if (o.k === 'write') {
        clocks[o.r] = Math.max(1, clocks[o.r] + o.dt); at(clocks[o.r]);
        const v = `v${n++}`; write(ds[o.r], id, v); expect(read(ds[o.r], id)).toBe(v);
      } else if (o.r !== o.s) sync(ds[o.r], ds[o.s]);
    }
    syncAll(ds);
    for (const r of [0, 1, 2]) {
      at(500);
      write(ds[r], id, `final${r}`);
      syncAll(ds);
      for (const d of ds) expect(read(d, id)).toBe(`final${r}`);
    }
  }), { numRuns: RUNS });
});
