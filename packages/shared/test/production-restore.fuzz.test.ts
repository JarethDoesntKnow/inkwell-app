import { expect, test } from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import { addManualItem, collectProduction, createElement, patchElement, readSceneRecords, removeElement, removeSceneRecord, replaceProduction, resolveElement } from '@inkwell/shared/modules/breakdown';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { LineLocks } from '../../../apps/server/src/lineLocks.js';
import { replaceScriptInYdoc, ydocToScript } from '@inkwell/shared/kernel';
import { allLines } from '@inkwell/shared/kernel';

const numRuns = Number(process.env.FUZZ_RUNS || 100);
test('local backup items retain their records through deletion, reuse, rename and sheet discard', () => {
  fc.assert(fc.property(fc.array(fc.constantFrom('rename', 'delete', 'reuse', 'discard'), { maxLength: 24 }), (ops) => {
    const p = new Y.Doc();
    const doc = parseFountain('INT. ROOM - DAY\n\nAlpha.');
    const scene = doc.blocks[0].id;
    const original = createElement(p, 'props', 'Alpha');
    patchElement(p, original, { name: 'Alpha', category: 'props' }, { notes: 'saved record' });
    addManualItem(p, 'd', scene, { name: 'Alpha', category: 'props', elementId: original });
    const saved = collectProduction(p, 'd', doc);
    const replacements = new Set<string>();
    for (const [i, op] of ops.entries()) {
      if (op === 'rename') patchElement(p, original, { name: 'Alpha', category: 'props' }, { name: 'Renamed ' + i });
      if (op === 'delete') removeElement(p, original);
      if (op === 'reuse') {
        const id = createElement(p, 'props', 'Alpha');
        if (id !== original) replacements.add(id);
      }
      if (op === 'discard') removeSceneRecord(p, 'd', scene);
    }
    replaceProduction(p, 'd', doc, saved);
    const item = readSceneRecords(p, 'd')[scene].items[0];
    expect(replacements.has(item.elementId!)).toBe(false);
    expect(resolveElement(p, item.elementId!)?.notes).toBe('saved record');
    p.destroy();
  }), { numRuns });
});

test('tree edits and full replacements keep locked lines exactly once with unique ids', () => {
  fc.assert(fc.property(fc.array(fc.boolean(), { maxLength: 20 }), (replacements) => {
    const d = new Y.Doc();
    const old = parseFountain('INT. ROOM - DAY\n\nAlpha.\n\nBravo.');
    replaceScriptInYdoc(d, old);
    const root = d.getXmlFragment('prosemirror');
    for (const node of root.toArray()) if (node instanceof Y.XmlElement) node.setAttribute('lockedBy', 'owner');
    const locks = new LineLocks(d);
    const expected = [...allLines(ydocToScript(d))];
    for (const replace of replacements) {
      if (replace) replaceScriptInYdoc(d, old);
      else if (root.length) root.delete(0, 1);
      locks.enforce('editor');
      const lines = [...allLines(ydocToScript(d))];
      expect(lines).toEqual(expected);
      expect(new Set(lines.map(l => l.id)).size).toBe(lines.length);
    }
    d.destroy();
  }), { numRuns });
});
