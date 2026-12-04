import { test, expect, vi } from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import { addSheetRow, createCallSheet, editCallSheet, projectCallSheets, sheetText } from '@inkwell/shared/modules/call-sheets';
import { createSchedule, createShootDay, projectSchedule } from '@inkwell/shared/modules/shooting-schedule';
import { scopeTextHistory, stepTextHistory } from '../src/kernel/editor/textHistory.js';
import { history, sheetGesture } from '../src/modules/call-sheets/history.js';
import { changedField, parseTimeInput } from '../src/modules/call-sheets/inputs.js';

vi.mock('../src/lib/store.js', () => ({ useStore: { getState: () => ({}) } }));

// Pre-QA stress seeds: 91731, 1028467, 4109473, 8675309.
const options = { numRuns: Number(process.env.FUZZ_RUNS || 150), ...(process.env.FUZZ_SEED ? { seed: Number(process.env.FUZZ_SEED) } : {}) };

test('unchanged fields produce no writes and time input keeps midnight, offset and fold', () => {
  fc.assert(fc.property(fc.string(), fc.string(), fc.integer({ min: 0, max: 1439 }), fc.integer({ min: -1, max: 7 }), (before, next, minute, offset) => {
    expect(changedField(before, before)).toBeUndefined();
    expect(changedField(before, next)).toBe(before === next ? undefined : next);
    const value = [Math.floor(minute / 60), minute % 60].map(n => String(n).padStart(2, '0')).join(':');
    expect(parseTimeInput(value, String(offset), 'later')).toEqual({ minute, dayOffset: offset, fold: 'later' });
    expect(parseTimeInput('', '', '')).toBeNull();
    expect(() => parseTimeInput(value, String(offset + 9), '')).toThrow();
  }), options);
});

test('web gesture undo follows the current sheet and preserves remote fields', () => {
  fc.assert(fc.property(fc.string({ maxLength: 100 }), fc.string({ maxLength: 100 }), (job, department) => {
    const doc = new Y.Doc(), peer = new Y.Doc();
    const replica = { writer: 'local', clock: 0 }, other = { writer: 'peer', clock: 0 };
    try {
      const schedule = createSchedule(doc, replica, 'Schedule', []);
      createShootDay(doc, replica, schedule, 'Day', 'UTC');
      const id = createCallSheet(doc, replica, projectSchedule(doc).days[0]);
      const row = addSheetRow(doc, replica, id, 'csRecipients', { displayName: 'Crew' });
      Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
      sheetGesture(doc, id, origin => editCallSheet(doc, replica, [['csRecipients', row, 'job', job]], origin));
      editCallSheet(peer, other, [['csRecipients', row, 'department', department]]);
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer));
      const current = () => projectCallSheets(doc).sheets[0].recipients[0];
      expect(history(doc, 'other sheet').canUndo()).toBe(false);
      history(doc, id).undo();
      expect(current()).toMatchObject({ job: '', department });
      history(doc, id).redo();
      expect(current()).toMatchObject({ job, department });
    } finally { doc.destroy(); peer.destroy(); }
  }), options);
});

test('pane history interleaves draft registers and all three shared text roots', () => {
  const doc = new Y.Doc(), peer = new Y.Doc();
  const replica = { writer: 'local', clock: 0 };
  try {
    const schedule = createSchedule(doc, replica, 'Schedule', []);
    createShootDay(doc, replica, schedule, 'Day', 'UTC');
    const id = createCallSheet(doc, replica, projectSchedule(doc).days[0]);
    const row = addSheetRow(doc, replica, id, 'csRecipients');
    const manager = history(doc, id), origin = Symbol('textarea');
    manager.addTrackedOrigin(origin);
    sheetGesture(doc, id, origin => editCallSheet(doc, replica, [['csSheets', id, 'title', 'New title']], origin));
    const texts = [sheetText(id, 'notices'), sheetText(id, 'privateNotes'), sheetText(row, 'instructions')]
      .map(root => doc.getText(root));
    for (const text of texts) {
      scopeTextHistory(manager, text);
      doc.transact(() => text.insert(0, 'Local'), origin);
    }
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
    peer.getText(sheetText(row, 'instructions')).insert(5, ' remote');
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer));
    stepTextHistory(manager, texts[0], false);
    expect(texts.map(text => text.toString())).toEqual(['', 'Local', 'Local remote']);
    stepTextHistory(manager, texts[0], true);
    manager.undo();
    manager.undo();
    expect(texts.map(text => text.toString())).toEqual(['', 'Local', ' remote']);
    expect(projectCallSheets(doc).sheets[0].title).toBe('New title');
    manager.undo();
    manager.undo();
    expect(projectCallSheets(doc).sheets[0].title).toBe('Day');
  } finally { doc.destroy(); peer.destroy(); }
});
