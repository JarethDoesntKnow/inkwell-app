import fc from 'fast-check';
import { expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import {
  addSheetRow, createCallSheet, editCallSheet, projectCallSheets, sheetText,
} from '@inkwell/shared/modules/call-sheets';
import {
  addContactRecord, contactText, editContacts, mergeContacts, projectContacts,
} from '@inkwell/shared/modules/contacts';
import {
  createSchedule, createShootDay, editSchedule, projectSchedule, scheduleNoteRoot,
} from '@inkwell/shared/modules/shooting-schedule';
import { productionText, readRegisters, writeFields } from '@inkwell/shared/modules/shot-list';
import { createFrame, setStoryboardTitle } from '@inkwell/shared/modules/storyboard';
import { scopeTextHistory, stepTextHistory } from '../src/kernel/editor/textHistory.js';
import { history as sheetHistory, sheetGesture } from '../src/modules/call-sheets/history.js';
import { contactGesture, history as contactHistory } from '../src/modules/contacts/history.js';
import { history as scheduleHistory, scheduleGesture } from '../src/modules/shooting-schedule/history.js';
import { edit as shotEdit, history as shotHistory } from '../src/modules/shot-list/history.js';
import { edit as storyboardEdit, history as storyboardHistory } from '../src/modules/storyboard/history.js';

vi.mock('../src/modules/contacts/model.js', () => ({ mayEditContacts: () => true }));
vi.mock('../src/modules/call-sheets/model.js', () => ({ mayEdit: () => true }));
vi.mock('../src/modules/shooting-schedule/data.js', () => ({ mayEditSchedule: () => true }));
vi.mock('../src/kernel/sync/index.js', () => ({ peek: () => undefined }));

const runs = {
  numRuns: Number(process.env.FUZZ_RUNS ?? 150),
  ...(process.env.FUZZ_SEED ? { seed: Number(process.env.FUZZ_SEED) } : {}),
};

test('pane Undo interleaves registers and shared notes in gesture order across all 5 production modules and never undoes remote edits', () => {
  fc.assert(fc.property(
    fc.constantFrom('contacts', 'call-sheets', 'schedule', 'shot-list', 'storyboard'),
    fc.string({ minLength: 1, maxLength: 16 }).filter(s => !s.includes('\0')),
    fc.string({ minLength: 1, maxLength: 16 }).filter(s => !s.includes('\0')),
    (mod, localNote, remoteNote) => {
      const doc = new Y.Doc(), peer = new Y.Doc();
      const local = { writer: 'local', clock: 0 }, remote = { writer: 'remote', clock: 0 };
      const textOrigin = Symbol('local textarea');
      try {
        if (mod === 'contacts') {
          const id = addContactRecord(doc, local, 'ctPeople', { displayName: 'Alex', company: 'Init' });
          const manager = contactHistory(doc, 'directory');
          const text = doc.getText(contactText(id));
          scopeTextHistory(manager, text);
          manager.addTrackedOrigin(textOrigin);

          contactGesture(doc, 'directory', o => editContacts(doc, local, [['ctPeople', id, 'company', 'LocalCo']], o));
          doc.transact(() => text.insert(0, localNote), textOrigin);
          Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
          editContacts(peer, remote, [['ctPeople', id, 'workPhone', '+999']]);
          peer.getText(contactText(id)).insert(peer.getText(contactText(id)).length, '|' + remoteNote);
          Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer));

          // Focused textarea undo only removes localNote, keeping LocalCo and remote edits.
          stepTextHistory(manager, text, false);
          expect(text.toString()).toBe('|' + remoteNote);
          expect(projectContacts(doc).byPerson.get(id)).toMatchObject({ company: 'LocalCo', workPhone: '+999' });
          // Redo local note, then verify pane Undo order: note first, then company; remote edits survive.
          stepTextHistory(manager, text, true);
          expect(text.toString()).toBe(localNote + '|' + remoteNote);
          manager.undo();
          expect(text.toString()).toBe('|' + remoteNote);
          expect(projectContacts(doc).byPerson.get(id)!.company).toBe('LocalCo');
          manager.undo();
          expect(projectContacts(doc).byPerson.get(id)).toMatchObject({ company: 'Init', workPhone: '+999' });
          expect(text.toString()).toBe('|' + remoteNote);
        } else if (mod === 'call-sheets') {
          const sched = createSchedule(doc, local, 'Main', []);
          createShootDay(doc, local, sched, 'Day 1', 'UTC');
          const sheet = createCallSheet(doc, local, projectSchedule(doc).days[0]);
          const row = addSheetRow(doc, local, sheet, 'csRecipients', { displayName: 'Cast' });
          const manager = sheetHistory(doc, sheet);
          const notices = doc.getText(sheetText(sheet, 'notices'));
          const instr = doc.getText(sheetText(row, 'instructions'));
          scopeTextHistory(manager, notices);
          scopeTextHistory(manager, instr);
          manager.addTrackedOrigin(textOrigin);

          sheetGesture(doc, sheet, o => editCallSheet(doc, local, [['csSheets', sheet, 'title', 'LocalTitle']], o));
          doc.transact(() => notices.insert(0, localNote), textOrigin);
          doc.transact(() => instr.insert(0, 'LocalInstr'), textOrigin);
          Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
          editCallSheet(peer, remote, [['csRecipients', row, 'phone', '+888']]);
          peer.getText(sheetText(sheet, 'notices')).insert(peer.getText(sheetText(sheet, 'notices')).length, '|' + remoteNote);
          Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer));

          // Focused undo on notices keeps instr, LocalTitle, and remote edits.
          stepTextHistory(manager, notices, false);
          expect(notices.toString()).toBe('|' + remoteNote);
          expect(instr.toString()).toBe('LocalInstr');
          expect(projectCallSheets(doc).sheets[0].title).toBe('LocalTitle');
          // Redoing notices places it on top of undoStack: [title, instr, notices].
          stepTextHistory(manager, notices, true);

          // Pane Undo reverses: notices -> instr -> title, while preserving remote phone & remote notice.
          manager.undo();
          expect(notices.toString()).toBe('|' + remoteNote);
          expect(instr.toString()).toBe('LocalInstr');
          manager.undo();
          expect(instr.toString()).toBe('');
          expect(projectCallSheets(doc).sheets[0].title).toBe('LocalTitle');
          manager.undo();
          expect(projectCallSheets(doc).sheets[0].title).toBe('Day 1');
          expect(projectCallSheets(doc).sheets[0].recipients[0].phone).toBe('+888');
          expect(notices.toString()).toBe('|' + remoteNote);
        } else if (mod === 'schedule') {
          const sched = createSchedule(doc, local, 'Main', []);
          const day = createShootDay(doc, local, sched, 'Day 1', 'UTC');
          const manager = scheduleHistory(doc, sched);
          const note = doc.getText(scheduleNoteRoot(day));
          scopeTextHistory(manager, note);
          manager.addTrackedOrigin(textOrigin);

          scheduleGesture(doc, sched, o => editSchedule(doc, local, [['scDays', day, 'label', 'LocalDay']], o));
          doc.transact(() => note.insert(0, localNote), textOrigin);
          Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
          editSchedule(peer, remote, [['scDays', day, 'unit', 'Second Unit']]);
          peer.getText(scheduleNoteRoot(day)).insert(peer.getText(scheduleNoteRoot(day)).length, '|' + remoteNote);
          Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer));

          manager.undo();
          expect(note.toString()).toBe('|' + remoteNote);
          expect(projectSchedule(doc).days[0].label).toBe('LocalDay');
          manager.undo();
          expect(projectSchedule(doc).days[0]).toMatchObject({ label: 'Day 1', unit: 'Second Unit' });
          expect(note.toString()).toBe('|' + remoteNote);
        } else if (mod === 'shot-list') {
          const docId = 'script-1';
          const shotId = crypto.randomUUID();
          writeFields(doc, docId, [['shotFields', shotId, 'exists', true], ['shotFields', shotId, 'title', '1A']]);
          const manager = shotHistory(doc, docId);
          const notes = productionText(doc, 'shotNotes', docId, shotId)!;
          scopeTextHistory(manager, notes);
          manager.addTrackedOrigin(textOrigin);

          shotEdit(doc, docId, o => writeFields(doc, docId, [['shotFields', shotId, 'title', '2B']], o));
          doc.transact(() => notes.insert(0, localNote), textOrigin);
          Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
          writeFields(peer, docId, [['shotFields', shotId, 'size', 'CU']]);
          const peerNotes = productionText(peer, 'shotNotes', docId, shotId)!;
          peerNotes.insert(peerNotes.length, '|' + remoteNote);
          Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer));

          manager.undo();
          expect(notes.toString()).toBe('|' + remoteNote);
          expect(readRegisters(doc, docId, ['shotFields']).data.get('shotFields')!.get(shotId)?.get('title')).toBe('2B');
          manager.undo();
          expect(readRegisters(doc, docId, ['shotFields']).data.get('shotFields')!.get(shotId)?.get('title')).toBe('1A');
          expect(readRegisters(doc, docId, ['shotFields']).data.get('shotFields')!.get(shotId)?.get('size')).toBe('CU');
          expect(notes.toString()).toBe('|' + remoteNote);
        } else {
          const docId = 'script-1';
          const shotId = crypto.randomUUID();
          writeFields(doc, docId, [['shotFields', shotId, 'exists', true]]);
          const frameId = createFrame(doc, docId, shotId);
          setStoryboardTitle(doc, docId, 'Board Init');
          const manager = storyboardHistory(doc, docId);
          const caption = productionText(doc, 'frameCaption', docId, frameId)!;
          scopeTextHistory(manager, caption);
          manager.addTrackedOrigin(textOrigin);

          storyboardEdit(doc, docId, o => setStoryboardTitle(doc, docId, 'Board Local', o));
          doc.transact(() => caption.insert(0, localNote), textOrigin);
          Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
          writeFields(peer, docId, [['frameFields', frameId, 'deleted', true]]);
          const peerCaption = productionText(peer, 'frameCaption', docId, frameId)!;
          peerCaption.insert(peerCaption.length, '|' + remoteNote);
          Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer));

          manager.undo();
          expect(caption.toString()).toBe('|' + remoteNote);
          expect(readRegisters(doc, docId, ['storyboardFields']).data.get('storyboardFields')!.get(docId)?.get('title')).toBe('Board Local');
          manager.undo();
          expect(readRegisters(doc, docId, ['storyboardFields']).data.get('storyboardFields')!.get(docId)?.get('title')).toBe('Board Init');
          expect(readRegisters(doc, docId, ['frameFields']).data.get('frameFields')!.get(frameId)?.get('deleted')).toBe(true);
          expect(caption.toString()).toBe('|' + remoteNote);
        }
      } finally { doc.destroy(); peer.destroy(); }
    },
  ), runs);
});

test('pane Undo after a remote merge undoes local alias edits and alias notes without undoing the remote merge', () => {
  const doc = new Y.Doc(), peer = new Y.Doc();
  const local = { writer: 'local', clock: 0 }, remote = { writer: 'remote', clock: 0 };
  const textOrigin = Symbol('alias notes');
  try {
    addContactRecord(doc, local, 'ctPeople', { displayName: 'Alice', workPhone: '+100' }, undefined, 'a');
    addContactRecord(doc, local, 'ctPeople', { displayName: 'Bob', workPhone: '+200' }, undefined, 'b');
    const manager = contactHistory(doc, 'directory');
    const aliasNotes = doc.getText(contactText('b'));
    scopeTextHistory(manager, aliasNotes);
    manager.addTrackedOrigin(textOrigin);

    contactGesture(doc, 'directory', o => editContacts(doc, local, [['ctPeople', 'b', 'workPhone', '+250']], o));
    doc.transact(() => aliasNotes.insert(0, 'Note on alias b'), textOrigin);

    // Remote peer merges a and b into survivor 'a' and adds a remote edit on 'a'.
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
    mergeContacts(peer, remote, 'a', 'b');
    editContacts(peer, remote, [['ctPeople', 'a', 'company', 'Remote Studio']]);
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer));

    expect(projectContacts(doc).people).toHaveLength(1);
    expect(projectContacts(doc).people[0]).toMatchObject({ id: 'a', workPhone: '+250', company: 'Remote Studio' });
    expect(projectContacts(doc).people[0].notes).toEqual([{ id: 'b', text: 'Note on alias b', invalid: false }]);

    // First pane Undo removes local alias note; remote merge and remote company stay intact.
    manager.undo();
    expect(projectContacts(doc).people).toHaveLength(1);
    expect(projectContacts(doc).people[0].notes).toEqual([{ id: 'b', text: '', invalid: false }]);
    expect(projectContacts(doc).people[0].workPhone).toBe('+250');
    expect(projectContacts(doc).people[0].company).toBe('Remote Studio');

    // Second pane Undo removes local alias phone edit (+250); remote merge and remote company stay intact.
    manager.undo();
    expect(projectContacts(doc).people).toHaveLength(1);
    expect(projectContacts(doc).people[0]).toMatchObject({ id: 'a', company: 'Remote Studio' });
    expect(projectContacts(doc).people[0].fields.get('workPhone')!.map(v => v.v)).not.toContain('+250');
  } finally { doc.destroy(); peer.destroy(); }
});
