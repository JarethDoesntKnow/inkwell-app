// B72: random tag / delete / re-tag / rename sequences. Every new mark points at a live
// identity, and every view's per-identity usage (Database rows, sheets and exports, tag
// names) agrees: a deleted identity's tags stay detached and are never matched by name.
import { test, expect } from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import { breakdownRecord, computeBreakdown, elementResolver, elementUsage, readElementRecords, removeElement, scriptWithElementNames, tagRecord } from '@inkwell/shared/modules/breakdown';
import { readMeta } from '@inkwell/shared/kernel';
import { type ScriptDoc } from '@inkwell/shared/kernel';
import { defineTag, elementTagFor } from './tagging';
import { renameElement } from './rename';

const runs = Number((globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.FUZZ_RUNS || 100);
const NAMES = ['Hero lamp', 'Lamp', 'Smoke gun', 'Rope'];

test('B72 property: tags, deletions, re-tags and renames keep usage by identity', () => {
  fc.assert(fc.property(
    fc.array(fc.record({ op: fc.integer({ min: 0, max: 3 }), name: fc.constantFrom(...NAMES), to: fc.constantFrom(...NAMES) }), { minLength: 1, maxLength: 40 }),
    (ops) => {
      const project = new Y.Doc(), script = new Y.Doc();
      const marks: string[] = [];
      for (const o of ops) {
        const res = elementResolver(project);
        const live = Object.values(res.all).find((r) => r.name === o.name);
        if (o.op <= 1) {
          // tag new words as `name`
          const { tag, created } = elementTagFor(script, project, 'props', o.name);
          if (created) defineTag(script, project, tag);
          const def = (readMeta(script).tags || []).find((t) => t.id === tag.id)!;
          expect(def.elementId && Object.hasOwn(elementResolver(project).all, def.elementId), 'a new mark points at a live identity').toBe(true);
          marks.push(tag.id);
        } else if (o.op === 2 && live) removeElement(project, live.id!);
        else if (o.op === 3 && live) renameElement(project, [script], live.id!, o.to);
      }
      const meta = readMeta(script);
      const doc: ScriptDoc = {
        meta: { ...meta, tags: meta.tags || [] },
        blocks: [
          { kind: 'line', id: 's1', type: 'scene', runs: [{ text: 'INT. ROOM - DAY' }] },
          ...marks.map((id, i) => ({ kind: 'line' as const, id: 'a' + i, type: 'action' as const, runs: [{ text: 'word ' + i, tags: [id] }] })),
        ],
      };
      const res = elementResolver(project);
      const named = scriptWithElementNames(project, doc);
      const b = computeBreakdown(named);
      const rows = elementUsage(res, b.elements);
      const details = readElementRecords(project);
      for (const def of doc.meta.tags || []) {
        const id = def.elementId!;
        const alive = Object.hasOwn(res.all, id);
        // tag names: a live identity shows its current name; a deleted one keeps its own
        expect(tagRecord(res, def)?.id).toBe(alive ? id : undefined);
        // sheets, graph and exports find records the same way
        expect(breakdownRecord(details, { key: 'props:' + def.name.toLowerCase(), elementId: id })?.id).toBe(alive ? id : undefined);
        if (!marks.includes(def.id)) continue;
        // the Database row for its uses is that identity, live or marked deleted, never another element
        const row = rows.find((r) => r.id === id);
        expect(row, 'a used identity has its own row').toBeTruthy();
        expect(row!.deleted).toBe(!alive);
        if (alive) expect(row!.record?.id).toBe(id);
        else expect(row!.name).toBe(named.meta.tags!.find((t) => t.id === def.id)!.name);
      }
      // one row per identity, every live element listed once, and no live row stands for a deleted identity
      const ids = rows.map((r) => r.id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const r of rows) if (!r.deleted) expect(r.id && Object.hasOwn(res.all, r.id)).toBe(true);
      for (const id of Object.keys(res.all)) expect(ids).toContain(id);
      // per identity, the Database counts the same uses as the breakdown
      for (const r of rows) {
        const uses = b.elements.filter((e) => e.elementId === r.id);
        expect(r.uses.length).toBe(uses.length);
      }
    },
  ), { numRuns: runs });
});
