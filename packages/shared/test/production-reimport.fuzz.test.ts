import { test, expect, vi } from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { parseFdx, writeFdx } from '@inkwell/shared/modules/transfer';
import { withProduction, collectProduction, restoreProduction, takeProduction, setSceneNotes, setSceneSnapshot, addManualItem, removeManualItem, readSceneRecords, remapBreakdownDocs, createElement, patchElement, readElementRecord, ELEMENT_FIELDS_MAP } from '@inkwell/shared/modules/breakdown';
import { type ScriptDoc } from '@inkwell/shared/kernel';
const runs = Number((globalThis as { process?: { env: Record<string, string> } }).process?.env.FUZZ_RUNS || 100);
test('mixed portable reimports preserve the same sheets', () => {
  fc.assert(fc.property(fc.array(fc.boolean(), { minLength: 1, maxLength: 12 }), fc.string({ minLength: 1, maxLength: 40 }).filter(s => !!s.trim()), (formats, note) => {
    const project = new Y.Doc(); let script = parseFountain('INT. ROOM - DAY\n\nAction.');
    setSceneNotes(project, 'script', script.blocks[0].id, note);
    for (const fdx of formats) {
      const saved = withProduction(script, collectProduction(project, 'script', script));
      script = fdx ? parseFdx(writeFdx(saved)) : JSON.parse(JSON.stringify(saved));
      restoreProduction(project, 'script', script, takeProduction(script));
      const result = collectProduction(project, 'script', script)!;
      expect(result.removed || []).toEqual([]);
      expect(result.scenes[0].notes).toBe(note);
    }
    project.destroy();
  }), { numRuns: runs });
});
// builder: B57 extends this property (the original stamps are all still drawn) with arbitrary stamps, several observed writes from either copy, and advancing time.
const hostileStamp = fc.oneof(
  fc.integer({ min: 0, max: 2 ** 48 - 1 }),
  fc.bigInt({ min: 0n, max: 10n ** 45n }).map(String),
  fc.string({ maxLength: 8 }),
  fc.double(),
  fc.constantFrom<unknown>(2 ** 48 - 1, 2 ** 48, 2 ** 48 + 1, Number.MAX_SAFE_INTEGER, '9'.repeat(100), 2 ** 53, Number.MAX_VALUE, Infinity, -Infinity, NaN, -1, null, {}, []),
);
test('later observed field edits beat hostile stamps on both copies', () => {
  fc.assert(fc.property(fc.array(hostileStamp, { minLength: 1, maxLength: 3 }), fc.array(fc.boolean(), { minLength: 1, maxLength: 5 }), fc.array(fc.integer({ min: 0, max: 2 ** 52 }), { minLength: 1, maxLength: 3 }), (stamps, writers, times) => {
    const a = new Y.Doc(), b = new Y.Doc();
    const id = createElement(a, 'props', 'Lamp');
    // builder: numeric writer IDs make hostile fields participate in resolution.
    stamps.forEach((stamp, i) => a.getMap(ELEMENT_FIELDS_MAP).set(`${id}|source|${9000000000+i}`, { v: 'hostile', t: stamp }));
    expect(readElementRecord(a, id)?.source).toBe('hostile');
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    patchElement(b, id, { name: 'Lamp', category: 'props' }, { source: 'later' });
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
    expect(readElementRecord(a, id)?.source).toBe('later');
    expect(readElementRecord(b, id)?.source).toBe('later');
    let last = 'later';
    writers.forEach((onA, i) => {
      const [from, to] = onA ? [a, b] : [b, a];
      last = `observed ${i}`;
      patchElement(from, id, { name: 'Lamp', category: 'props' }, { source: last });
      Y.applyUpdate(to, Y.encodeStateAsUpdate(from));
      for (const doc of [a, b]) expect(readElementRecord(doc, id)?.source).toBe(last);
    });
    // with no further writes, time passing never changes the winner
    const clock = vi.spyOn(Date, 'now');
    try {
      for (const now of [...times, Number.MAX_SAFE_INTEGER]) {
        clock.mockReturnValue(now);
        for (const doc of [a, b]) expect(readElementRecord(doc, id)?.source).toBe(last);
      }
    } finally { clock.mockRestore(); }
    a.destroy(); b.destroy();
  }), { numRuns: runs });
});

// B73: whatever is edited between imports (notes, review, items), and after the project is
// duplicated, importing the same JSON or FDX file again never changes what the target has.
// B73 (round 22): items removed, notes cleared and reviews cleared after an import stay so
// when the same content is imported again.
test('B73 property: repeated JSON/FDX imports keep notes, items and review edited since', () => {
  const scenes = (s: ScriptDoc) => s.blocks.filter((b) => b.kind === 'line' && b.type === 'scene').map((b) => b.id);
  fc.assert(fc.property(fc.array(fc.record({ op: fc.integer({ min: 0, max: 7 }), scene: fc.integer({ min: 0, max: 1 }), text: fc.string({ minLength: 1, maxLength: 12 }).filter((s) => !!s.trim()), fdx: fc.boolean() }), { minLength: 1, maxLength: 24 }), (ops) => {
    const project = new Y.Doc();
    let doc = 'script', copies = 0;
    let script = parseFountain('INT. ROOM - DAY\n\nAction.\n\nEXT. YARD - NIGHT\n\nRain.');
    setSceneNotes(project, doc, scenes(script)[0], 'FILE NOTE');
    addManualItem(project, doc, scenes(script)[0], { category: 'sfx', name: 'Rain machine' });
    setSceneSnapshot(project, doc, scenes(script)[1], { number: '2', heading: 'EXT. YARD - NIGHT', hash: 'file' });
    const saved = withProduction(script, collectProduction(project, doc, script));
    const fdx = writeFdx(saved), json = JSON.stringify(saved);
    // after an import: what people removed or cleared since, per scene position
    let imported = false;
    const removed = [new Set<string>(), new Set<string>()], cleared = [false, false], unreviewed = [false, false];
    for (const o of ops) {
      const id = scenes(script)[o.scene];
      if (o.op === 0) { setSceneNotes(project, doc, id, o.text); cleared[o.scene] = false; }
      if (o.op === 1) { setSceneSnapshot(project, doc, id, { number: String(o.scene + 1), heading: o.text, hash: o.text }); unreviewed[o.scene] = false; }
      if (o.op === 2) { const key = addManualItem(project, doc, id, { category: 'props', name: o.text }); if (key) removed[o.scene].delete(key); }
      if (o.op === 5) {
        const items = readSceneRecords(project, doc)[id]?.items ?? [];
        const victim = items[o.text.length % Math.max(1, items.length)];
        if (victim?.elementId) { removeManualItem(project, doc, id, victim.elementId); if (imported) removed[o.scene].add(victim.elementId); }
      }
      if (o.op === 6) { setSceneNotes(project, doc, id, ''); if (imported) cleared[o.scene] = true; }
      if (o.op === 7) { setSceneSnapshot(project, doc, id, null); if (imported) unreviewed[o.scene] = true; }
      if (o.op === 3) {
        const next = 'copy' + ++copies;
        remapBreakdownDocs(project, new Map([[doc, next]]));
        doc = next;
      }
      if (o.op === 4) {
        const before = readSceneRecords(project, doc), ids = scenes(script);
        const next: ScriptDoc = o.fdx ? parseFdx(fdx) : JSON.parse(json);
        restoreProduction(project, doc, next, takeProduction(next));
        const after = readSceneRecords(project, doc), now = scenes(next);
        ids.forEach((sid, i) => {
          const had = before[sid], has = after[now[i]];
          if (!had) return;
          if (had.notes.trim()) expect(has?.notes).toBe(had.notes);
          if (had.snapshot) expect(has?.snapshot).toEqual(had.snapshot);
          for (const item of had.items) expect(has?.items.map((x) => x.elementId)).toContain(item.elementId);
        });
        // nothing is left behind as a recovery sheet
        expect(Object.keys(after).filter((k) => !now.includes(k))).toEqual([]);
        // and nothing removed or cleared since an earlier import of this content comes back
        now.forEach((sid, i) => {
          const has = after[sid];
          for (const key of removed[i]) expect(has?.items.map((x) => x.elementId) ?? []).not.toContain(key);
          if (cleared[i]) expect(has?.notes ?? '').toBe('');
          if (unreviewed[i]) expect(has?.snapshot).toBeUndefined();
        });
        imported = true;
        script = next;
      }
    }
    project.destroy();
  }), { numRuns: runs });
});
