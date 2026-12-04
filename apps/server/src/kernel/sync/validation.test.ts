import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { updateMayTouchRoots } from './validation.js';

const ownsMood = (root: string) => root === 'mbBoards' || root.startsWith('pptext:["moodboards",');

describe('updateMayTouchRoots', () => {
  it('returns false only when neither the document nor incoming string-parented items touch owned roots', () => {
    const doc = new Y.Doc({ gc: false });
    const client = new Y.Doc({ gc: false });
    client.getMap('elementFields').set('x|notes|1', { v: 'ok', t: 1 });
    const unrelated = Y.decodeUpdate(Y.encodeStateAsUpdate(client)).structs;
    expect(updateMayTouchRoots(doc, unrelated, ownsMood)).toBe(false);

    // Introducing an owned root must return true.
    const moodClient = new Y.Doc({ gc: false });
    moodClient.getMap('mbBoards').set('["b1","exists","o1"]', { v: true, o: 'o1', p: [] });
    const introduces = Y.decodeUpdate(Y.encodeStateAsUpdate(moodClient)).structs;
    expect(updateMayTouchRoots(doc, introduces, ownsMood)).toBe(true);

    // Once the document contains an owned root, even unrelated updates return true.
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(moodClient));
    expect(updateMayTouchRoots(doc, unrelated, ownsMood)).toBe(true);
  });

  it('fails closed for empty structs, skips, or non-string parent items', () => {
    const doc = new Y.Doc({ gc: false });
    expect(updateMayTouchRoots(doc, [], ownsMood)).toBe(true);

    const skip = new Y.Skip(Y.createID(1, 0), 1);
    expect(updateMayTouchRoots(doc, [skip], ownsMood)).toBe(true);

    // An update whose item inherits parent via origin (parent === null) must fail closed.
    const client = new Y.Doc({ gc: false });
    const text = client.getText('notes');
    text.insert(0, 'a');
    const sv = Y.encodeStateVector(client);
    text.insert(1, 'b');
    const cont = Y.decodeUpdate(Y.encodeStateAsUpdate(client, sv)).structs;
    expect(updateMayTouchRoots(doc, cont, ownsMood)).toBe(true);
  });
});
