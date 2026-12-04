import { expect, test } from 'vitest';
import * as Y from 'yjs';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { replaceScriptInYdoc, ydocToScript } from '@inkwell/shared/kernel';
import { LineLocks } from '../../../../server/src/lineLocks';

const SRC = 'INT. KITCHEN - NIGHT\n\nMaya grabs a red umbrella.\n\nJonas waits by the car.\n';
function lines(d: Y.Doc) { return ydocToScript(d).blocks.flatMap((b: any) => (b.kind === "columns" ? b.columns.flat() : [b])).map((l: any) => ({ ...l, text: l.runs.map((r: any) => r.text).join("") })); }

test('B19 B37 restoring an old version by a non-owner keeps every locked line exactly once', () => {
  const old = parseFountain(SRC);
  const d = new Y.Doc();
  replaceScriptInYdoc(d, old);
  const locks = new LineLocks(d);
  // Bob locks the umbrella line and rewrites it
  const frag = d.getXmlFragment('prosemirror');
  const target = frag.toArray().find((n) => n instanceof Y.XmlElement && n.toString().includes('umbrella')) as Y.XmlElement;
  const id = target.getAttribute('id');
  target.setAttribute('lockedBy', 'bob');
  const text = target.toArray()[0] as Y.XmlText;
  text.insert(text.length, ' BOB FINAL');
  locks.enforce('bob');
  // Alice (editor, not the lock owner) restores the earlier version through POST /docs/:id/restore
  replaceScriptInYdoc(d, old);
  locks.enforce('alice');
  const after = lines(d);
  const withId = after.filter((l: any) => l.id === id);
  const umbrella = after.filter((l: any) => /umbrella/.test(l.text));
  expect.soft(umbrella).toHaveLength(1);
  expect.soft(withId).toHaveLength(1);
  expect.soft(umbrella[0]?.text).toContain('BOB FINAL');
});
