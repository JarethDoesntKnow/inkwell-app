import { expect, test, vi } from 'vitest';
import { EditorState } from 'prosemirror-state';
import * as Y from 'yjs';
import { screenplaySchema as schema, blocksToPmJson, seqIds, type Line } from '@inkwell/shared/kernel';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { replaceScriptInYdoc } from '@inkwell/shared/kernel';
import { lockPlugin } from '#modules/locking';
import { sceneLockedByOther } from '../bootstrap/sceneMutations.js';

vi.mock('../lib/store.js', () => ({ useStore: { getState: () => ({}) } }));
vi.useFakeTimers();

test('card and editor lock policies agree on which scenes another user may change', () => {
  const script = parseFountain('INT. ONE - DAY\n\nFree words.\n\nINT. TWO - DAY\n\nHeld words.\n\nMore words.\n\nINT. THREE - DAY\n\nOwn words.\n', { genId: seqIds() });
  const lines = script.blocks as Line[];
  lines[3].lockedBy = 'alice';
  lines[6].lockedBy = 'bob';
  const ydoc = new Y.Doc();
  replaceScriptInYdoc(ydoc, script);
  const doc = schema.nodeFromJSON(blocksToPmJson(script.blocks));
  const scenes = lines.filter((l) => l.type === 'scene').map((l) => l.id);

  for (const me of ['alice', 'bob', 'carol']) {
    let refusals = 0;
    const state = EditorState.create({ schema, doc, plugins: [lockPlugin(() => me, () => refusals++)] });
    // the editor refuses typing in a line someone else holds
    const editorBlocked = new Set<string>();
    let scene = '';
    state.doc.forEach((node, offset) => {
      if (node.attrs.type === 'scene') scene = node.attrs.id as string;
      const tr = state.tr.insertText('x', offset + 1);
      if (state.applyTransaction(tr).state === state) editorBlocked.add(scene);
    });
    const cardBlocked = new Set(scenes.filter((id) => sceneLockedByOther(ydoc, id, me)));
    expect([...editorBlocked].sort(), me).toEqual([...cardBlocked].sort());
    vi.runAllTimers();
    expect(refusals > 0, me).toBe(cardBlocked.size > 0);
  }
  expect(sceneLockedByOther(ydoc, scenes[1], 'carol')).toBe(true);
  expect(sceneLockedByOther(ydoc, scenes[0], 'carol')).toBe(false);
});
