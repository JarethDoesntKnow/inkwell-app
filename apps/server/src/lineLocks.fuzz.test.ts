import { expect, test } from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import { emptyDoc, type Line } from '@inkwell/shared/kernel';
import { replaceScriptInYdoc, ydocToScript } from '@inkwell/shared/kernel';
import { LineLocks } from './lineLocks.js';

const types = ['scene', 'action', 'character', 'parenthetical', 'dialogue', 'transition', 'shot', 'centered', 'note', 'lyrics', 'section', 'synopsis', 'pagebreak', 'video', 'audio', 'text', 'custom'];
test('real script with every block, marks, tags, revisions, columns and locks is unchanged', () => {
  const doc = new Y.Doc();
  const script = emptyDoc();
  script.blocks = types.map((type, i): Line => ({ kind: 'line', id: `line-${i}`, type, sceneNumber: '2A', omitted: true, color: '#123456', level: 2, ml: 1, mr: 2, lockedBy: 'alice', revLine: 'r:added', revType: 'r:action', revOmit: 'r', runs: [{ text: 'Marked', bold: true, italic: true, underline: true, tags: ['prop', 'cast'], rev: 'r' }, { text: 'Deleted', del: true, rev: 'r' }] }));
  script.blocks.push({ kind: 'columns', id: 'dual', variant: 'dual', columns: [[{ kind: 'line', id: 'left', type: 'dialogue', runs: [{ text: 'Left' }] }], [{ kind: 'line', id: 'right', type: 'dialogue', runs: [{ text: 'Right' }] }]] });
  replaceScriptInYdoc(doc, script);
  const before = Y.encodeStateAsUpdate(doc);
  const jsonBefore = doc.getXmlFragment('prosemirror').toJSON();
  new LineLocks(doc).enforce('bob');
  expect(doc.getXmlFragment('prosemirror').toJSON()).toEqual(jsonBefore);
  expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
});

test('hostile edit sequences survive wire round trip and reload with protected identities', () => {
  fc.assert(fc.property(fc.array(fc.tuple(fc.integer({ min: 0, max: 6 }), fc.string()), { maxLength: 30 }), edits => {
    const doc = new Y.Doc();
    const root = doc.getXmlFragment('prosemirror');
    const original = new Y.XmlElement('line');
    original.setAttribute('id', 'locked'); original.setAttribute('lockedBy', 'alice');
    original.insert(0, [new Y.XmlText('Protected')]); root.insert(0, [original]);
    const stale = new Y.Doc().getXmlFragment('stale'); stale.insert(0, [original.clone()]);
    const columns = new Y.XmlElement('columns'); columns.setAttribute('id', 'columns');
    const column = new Y.XmlElement('column');
    const other = new Y.XmlElement('line'); other.setAttribute('id', 'other'); other.setAttribute('lockedBy', 'carol'); other.insert(0, [new Y.XmlText('Also protected')]);
    column.insert(0, [other]); columns.insert(0, [column]); root.insert(root.length, [columns]);
    const locks = new LineLocks(doc);
    for (const [op, key] of edits) {
      const line = root.toArray().find(n => n instanceof Y.XmlElement && n.getAttribute('id') === 'locked') as Y.XmlElement;
      if (op === 0) { const value = new Y.Map(); value.set('nested', new Y.Array()); line.setAttribute(key, value as never); }
      if (op === 1) line.setAttribute(key, { unsafe: [] } as never);
      if (op === 2) root.insert(root.length, [stale.get(0).clone()]);
      if (op === 3) { root.delete(0, root.length); root.insert(0, [stale.get(0).clone()]); }
      if (op === 4) { line.delete(0, line.length); line.insert(0, [new Y.XmlText(key)]); }
      if (op === 5) { const bad = new Y.XmlElement('unknown'); root.insert(0, [bad]); }
      if (op === 6) { const parent = line.parent as Y.XmlFragment; parent.delete(parent.toArray().indexOf(line), 1); }
      locks.enforce('bob');
      const fresh = new Y.Doc(); Y.applyUpdate(fresh, Y.encodeStateAsUpdate(doc)); new LineLocks(fresh);
      const script = ydocToScript(fresh);
      const lines = script.blocks.flatMap(b => b.kind === 'line' ? [b] : b.columns.flat());
      expect(lines).toHaveLength(2);
      expect(lines.find(l => l.id === 'locked')).toMatchObject({ lockedBy: 'alice', runs: [{ text: 'Protected' }] });
      expect(lines.find(l => l.id === 'other')).toMatchObject({ lockedBy: 'carol', runs: [{ text: 'Also protected' }] });
      const ids = new Set<string>();
      const visit = (parent: Y.XmlFragment | Y.XmlElement) => {
        for (const node of parent.toArray()) if (node instanceof Y.XmlElement) {
          const id = node.getAttribute('id');
          if (id) { expect(ids.has(id)).toBe(false); ids.add(id); }
          for (const value of Object.values(node.getAttributes())) expect(value === null || ['string', 'number', 'boolean'].includes(typeof value)).toBe(true);
          visit(node);
        }
      };
      visit(fresh.getXmlFragment('prosemirror'));
      fresh.destroy();
    }
    doc.destroy();
  }), { numRuns: Number(process.env.FUZZ_RUNS || 100) });
});

test('an internal repair error restores the last valid script and permits reload', () => {
  const doc = new Y.Doc();
  replaceScriptInYdoc(doc, { ...emptyDoc(), blocks: [{ kind: 'line', id: 'locked', lockedBy: 'alice', type: 'action', runs: [{ text: 'Protected' }] }] });
  const locks = new LineLocks(doc);
  const root = doc.getXmlFragment('prosemirror');
  const transact = doc.transact.bind(doc);
  root.delete(0, root.length);
  let fail = true;
  doc.transact = ((...args: Parameters<Y.Doc['transact']>) => {
    if (fail) { fail = false; throw new Error('injected repair error'); }
    return transact(...args);
  }) as Y.Doc['transact'];
  expect(() => locks.enforce('bob')).not.toThrow();
  const reloaded = new Y.Doc(); Y.applyUpdate(reloaded, Y.encodeStateAsUpdate(doc));
  expect(() => new LineLocks(reloaded)).not.toThrow();
  expect(ydocToScript(reloaded).blocks[0]).toMatchObject({ id: 'locked', lockedBy: 'alice', runs: [{ text: 'Protected' }] });
});

test('owner-authorized whole replacement retains the replacement content', () => {
  const doc = new Y.Doc();
  const script = { ...emptyDoc(), blocks: [{ kind: 'line' as const, id: 'owned', lockedBy: 'alice', type: 'action', runs: [{ text: 'Before' }] }] };
  replaceScriptInYdoc(doc, script);
  const locks = new LineLocks(doc);
  script.blocks[0].runs[0].text = 'Owner replacement';
  replaceScriptInYdoc(doc, script);
  locks.enforce('alice');
  expect(ydocToScript(doc).blocks).toEqual(script.blocks);
});
