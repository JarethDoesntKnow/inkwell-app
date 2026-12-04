import { expect, test } from 'vitest';
import * as Y from 'yjs';
import { LineLocks } from './lineLocks.js';

test('stale text and marks converge to the locked content, while the owner can edit and unlock', () => {
  const doc = new Y.Doc();
  const line = new Y.XmlElement('line');
  const text = new Y.XmlText();
  line.insert(0, [text]);
  doc.getXmlFragment('prosemirror').insert(0, [line]);
  text.insert(0, 'Protected');
  const stale = new Y.Doc();
  Y.applyUpdate(stale, Y.encodeStateAsUpdate(doc));
  const locks = new LineLocks(doc);
  line.setAttribute('lockedBy', 'alice');
  locks.enforce('alice');
  const staleText = (stale.getXmlFragment('prosemirror').get(0) as Y.XmlElement).get(0) as Y.XmlText;
  staleText.insert(0, 'intrusion');
  staleText.format(0, 2, { bold: {} });
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(stale));
  locks.enforce('bob');
  expect(line.toString()).toContain('Protected');
  expect(line.toString()).not.toContain('intrusion');
  expect(line.toString()).not.toContain('bold');
  line.removeAttribute('lockedBy');
  locks.enforce('bob');
  expect(line.getAttribute('lockedBy')).toBe('alice');
  line.removeAttribute('lockedBy');
  locks.enforce('alice');
  (line.get(0) as Y.XmlText).insert(0, 'Allowed ');
  locks.enforce('bob');
  Y.applyUpdate(stale, Y.encodeStateAsUpdate(doc));
  expect(stale.getXmlFragment('prosemirror').toString()).toBe(doc.getXmlFragment('prosemirror').toString());
  expect(line.toString()).toContain('Allowed Protected');
});

test('random hostile tree edits preserve every locked line and converge', async () => {
  const fc = await import('fast-check');
  fc.assert(fc.property(fc.array(fc.boolean(), { minLength: 1, maxLength: 8 }), fc.array(fc.tuple(fc.nat(), fc.integer({ min: 0, max: 8 })), { maxLength: 35 }), (nested, edits) => {
    const server = new Y.Doc();
    const root = server.getXmlFragment('prosemirror');
    for (const [i, inside] of nested.entries()) {
      const line = new Y.XmlElement('line');
      line.setAttribute('id', `locked-${i}`);
      line.setAttribute('type', 'action');
      line.setAttribute('lockedBy', 'alice');
      const text = new Y.XmlText();
      line.insert(0, [text]);
      if (inside) {
        const columns = new Y.XmlElement('columns');
        const column = new Y.XmlElement('column');
        column.insert(0, [line]); columns.insert(0, [column]); root.insert(root.length, [columns]);
      } else root.insert(root.length, [line]);
      text.insert(0, `Protected ${i}`); text.format(0, 2, { bold: {} });
    }
    const lines = (d: Y.Doc) => {
      const found: Y.XmlElement[] = [];
      const visit = (n: Y.XmlElement | Y.XmlText | Y.XmlHook) => { if (n instanceof Y.XmlElement) { if (n.nodeName === 'line') found.push(n); else n.toArray().forEach(visit); } };
      d.getXmlFragment('prosemirror').toArray().forEach(visit);
      return found;
    };
    const expected = lines(server).map((n) => n.toString()).sort();
    const locks = new LineLocks(server);
    const clients = [new Y.Doc(), new Y.Doc()];
    clients.forEach((d) => Y.applyUpdate(d, Y.encodeStateAsUpdate(server)));
    for (const [index, op] of edits) {
      const client = clients[index % 2];
      const r = client.getXmlFragment('prosemirror');
      const candidates = lines(client);
      const line = candidates[index % candidates.length];
      client.transact(() => {
        if (op === 0) line.setAttribute('type', 'scene');
        if (op === 1) { line.setAttribute('id', 'forged'); line.removeAttribute('lockedBy'); line.setAttribute('margin', '99'); }
        if (op === 2) (line.get(0) as Y.XmlText).insert(0, 'bad');
        if (op === 3) (line.get(0) as Y.XmlText).format(0, 2, { italic: {} });
        if (op === 4 && r.length) r.delete(index % r.length, 1);
        if (op === 5) { const block = new Y.XmlElement('columns'); r.insert(0, [block]); }
        if (op === 7) { const parent = line.parent as Y.XmlElement | Y.XmlFragment; const ancestor = parent.parent as Y.XmlElement | Y.XmlFragment | null; if (ancestor) ancestor.delete(ancestor.toArray().indexOf(parent as Y.XmlElement), 1); }
        if (op === 8) { const text = line.get(0) as Y.XmlText; text.delete(0, text.length); }
        if (op === 6) { const extra = new Y.XmlElement('line'); r.insert(0, [extra]); r.delete(0, 1); }
      });
      Y.applyUpdate(server, Y.encodeStateAsUpdate(client)); locks.enforce('bob');
      clients.forEach((d) => Y.applyUpdate(d, Y.encodeStateAsUpdate(server)));
      for (const d of [server, ...clients]) {
        expect(lines(d).map((n) => n.toString()).sort()).toEqual(expected);
        expect(d.getXmlFragment('prosemirror').toString()).toBe(root.toString());
      }
    }
  }), { numRuns: 100 });
});

test('all attributes are restored, and only the owner can change them', () => {
  const doc = new Y.Doc();
  const line = new Y.XmlElement('line');
  doc.getXmlFragment('prosemirror').insert(0, [line]);
  const attributes = { id: 'original', type: 'dialogue', ml: 1, margins: { left: 1, right: 2 }, sceneNumber: '2A', lockedBy: 'alice' };
  for (const [key, value] of Object.entries(attributes)) line.setAttribute(key, value as string);
  const locks = new LineLocks(doc);
  for (const key of Object.keys(attributes)) line.removeAttribute(key);
  line.setAttribute('unexpected', 'intrusion');
  locks.enforce('bob');
  // builder: use the schema's ml attribute; align is unknown, and object margins are invalid.
  const { margins, ...safeAttributes } = attributes;
  expect(line.getAttributes()).toEqual(safeAttributes);
  expect(line.getAttribute('margins')).toBeUndefined();
  line.setAttribute('ml', 'right');
  locks.enforce('alice');
  line.setAttribute('ml', 'left');
  locks.enforce('bob');
  expect(line.getAttribute('ml')).toBe('right');
});

test('orphan release policy permits an explicit unlock but preserves content and ancestor deletion protection', () => {
  const doc = new Y.Doc(), root = doc.getXmlFragment('prosemirror');
  const line = new Y.XmlElement('line'); line.setAttribute('id', 'orphan'); line.setAttribute('lockedBy', 'departed');
  line.insert(0, [new Y.XmlText('Protected')]); root.insert(0, [line]);
  const locks = new LineLocks(doc, { mayRelease: () => true });
  (line.get(0) as Y.XmlText).insert(0, 'forged'); locks.enforce('owner');
  expect((line.get(0) as Y.XmlText).toString()).toBe('Protected');
  root.delete(0, 1); locks.enforce('owner');
  const restored = root.get(0) as Y.XmlElement;
  expect((restored.get(0) as Y.XmlText).toString()).toBe('Protected');
  restored.removeAttribute('lockedBy'); locks.enforce('owner');
  expect(restored.getAttribute('lockedBy')).toBeUndefined();
  doc.destroy();
});
