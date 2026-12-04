import { expect, test } from 'vitest';
import * as Y from 'yjs';
import { productionText, readRegisters, writeFields } from '@inkwell/shared/modules/shot-list';
import { edit, history, textHistory } from '../src/modules/shot-list/history.js';
import { mapSelection } from '../src/modules/shot-list/TextInput.js';

for (const field of ['shotNotes', 'shotImageAlt'] as const) {
  test(`undo and redo in ${field} keep peer text and map the caret through each change`, () => {
    const local = new Y.Doc();
    const peer = new Y.Doc();
    try {
      const text = productionText(local, field, 'doc', 'id')!;
      text.insert(0, 'Start End');
      Y.applyUpdate(peer, Y.encodeStateAsUpdate(local));
      const inverse = history(local, 'doc');
      const origin = Symbol('local input');
      inverse.addToScope(text);
      inverse.addTrackedOrigin(origin);
      local.transact(() => text.insert(6, 'local '), origin);
      let caret = 12;
      text.observe(event => {
        [caret] = mapSelection(event.delta, caret, caret);
      });
      productionText(peer, field, 'doc', 'id')!.insert(0, 'Peer ');
      Y.applyUpdate(local, Y.encodeStateAsUpdate(peer, Y.encodeStateVector(local)));
      expect(caret).toBe(17);
      inverse.undo();
      expect(text.toString()).toBe('Peer Start End');
      expect(caret).toBe(11);
      inverse.redo();
      expect(text.toString()).toBe('Peer Start local End');
      expect(caret).toBe(11);
    } finally {
      local.destroy();
      peer.destroy();
    }
  });

  test(`per-field textHistory for ${field} never falls through to structural shot history`, () => {
    const doc = new Y.Doc();
    try {
      edit(doc, 'doc', origin => {
        writeFields(doc, 'doc', [
          ['shotFields', 'shot-1', 'exists', true],
          ['shotFields', 'shot-1', 'angle', 'low'],
        ], origin);
      });
      const text = productionText(doc, field, 'doc', 'shot-1')!;
      const manager = textHistory(text);
      const textOrigin = Symbol('focused text');
      manager.addTrackedOrigin(textOrigin);

      // Undo in an untouched text field must be a no-op and leave structural fields intact.
      expect(manager.canUndo()).toBe(false);
      manager.undo();
      manager.undo();
      const fields = readRegisters(doc, 'doc', ['shotFields']).data.get('shotFields')?.get('shot-1');
      expect(fields?.get('exists')).toBe(true);
      expect(fields?.get('angle')).toBe('low');

      // Type, perform a structural edit, type more, then undo in the text field:
      // only the text edits revert, never the structural angle change.
      doc.transact(() => text.insert(0, 'first'), textOrigin);
      edit(doc, 'doc', origin => {
        writeFields(doc, 'doc', [['shotFields', 'shot-1', 'angle', 'high']], origin);
      });
      doc.transact(() => text.insert(text.length, ' second'), textOrigin);
      manager.undo();
      expect(text.toString()).toBe('first');
      expect(readRegisters(doc, 'doc', ['shotFields']).data.get('shotFields')?.get('shot-1')?.get('angle')).toBe('high');
      manager.undo();
      expect(text.toString()).toBe('');
      manager.undo();
      expect(readRegisters(doc, 'doc', ['shotFields']).data.get('shotFields')?.get('shot-1')?.get('angle')).toBe('high');
      expect(readRegisters(doc, 'doc', ['shotFields']).data.get('shotFields')?.get('shot-1')?.get('exists')).toBe(true);
    } finally {
      doc.destroy();
    }
  });
}

test('structural shot undo stays with its script within a project', () => {
  const doc = new Y.Doc();
  try {
    for (const docId of ['a', 'b']) {
      edit(doc, docId, origin => {
        writeFields(doc, docId, [['shotFields', 'shot-1', 'exists', true]], origin);
      });
    }
    history(doc, 'b').undo();
    expect(readRegisters(doc, 'a', ['shotFields']).data.get('shotFields')?.get('shot-1')?.get('exists')).toBe(true);
    expect(readRegisters(doc, 'b', ['shotFields']).data.get('shotFields')?.has('shot-1')).toBe(false);
  } finally {
    doc.destroy();
  }
});
