import * as Y from 'yjs';
import { expect, test, vi } from 'vitest';
vi.mock('./model.js', () => ({ mayEditContacts: () => true }));
vi.mock('../../kernel/sync/index.js', () => ({ peek: () => undefined }));
import { tupleKey } from '@inkwell/shared/kernel';
import { addContactRecord, contactText, editContacts, mergeContacts, projectContacts } from '@inkwell/shared/modules/contacts';
import { scopeTextHistory, stepTextHistory } from '../../kernel/editor/textHistory.js';
import { contactGesture, history, stepContactField } from './history.js';

test('focused undo and redo preserve unrelated local gestures and remote edits', () => {
  const doc = new Y.Doc();
  const local = { writer: 'local', clock: 0 }, remote = { writer: 'remote', clock: 0 };
  try {
    const id = addContactRecord(doc, local, 'ctPeople', { displayName: 'Alex' });
    const manager = history(doc, 'script');
    contactGesture(doc, 'script', origin => editContacts(doc, local, [['ctPeople', id, 'workPhone', '+123']], origin), 'phone');
    contactGesture(doc, 'script', origin => editContacts(doc, local, [['ctPeople', id, 'company', 'Studio']], origin), 'company');
    editContacts(doc, remote, [['ctPeople', id, 'workEmail', 'remote@example.test']]);
    stepContactField(manager, 'phone', false);
    expect(projectContacts(doc).people[0]).toMatchObject({ workPhone: '', company: 'Studio', workEmail: 'remote@example.test' });
    stepContactField(manager, 'phone', true);
    expect(projectContacts(doc).people[0].workPhone).toBe('+123');
    stepContactField(manager, 'company', false);
    expect(projectContacts(doc).people[0]).toMatchObject({ workPhone: '+123', company: '' });
  } finally { doc.destroy(); }
});

test('directory undo interleaves register gestures and shared production notes while focused text undo stays local', () => {
  const doc = new Y.Doc();
  const local = { writer: 'local', clock: 0 };
  try {
    const id = addContactRecord(doc, local, 'ctPeople', { displayName: 'Alex', company: 'Initial' });
    const manager = history(doc, 'directory');
    const notes = doc.getText(contactText(id));
    const textOrigin = Symbol('notes');
    scopeTextHistory(manager, notes);
    manager.addTrackedOrigin(textOrigin);
    contactGesture(doc, 'directory', origin => editContacts(doc, local, [['ctPeople', id, 'company', 'Updated']], origin), 'company');
    doc.transact(() => notes.insert(0, 'Note one'), textOrigin);
    stepTextHistory(manager, notes, false);
    expect(notes.toString()).toBe('');
    expect(projectContacts(doc).people[0].company).toBe('Updated');
    stepTextHistory(manager, notes, false);
    expect(projectContacts(doc).people[0].company).toBe('Updated');
    stepTextHistory(manager, notes, true);
    expect(notes.toString()).toBe('Note one');
    manager.undo();
    expect(notes.toString()).toBe('');
    expect(projectContacts(doc).people[0].company).toBe('Updated');
    manager.undo();
    expect(projectContacts(doc).people[0].company).toBe('Initial');
  } finally { doc.destroy(); }
});

test('focused field undo and redo resolve across all aliases in a 3-way merged contact class', () => {
  const doc = new Y.Doc();
  const local = { writer: 'local', clock: 0 }, remote = { writer: 'remote', clock: 0 };
  try {
    addContactRecord(doc, local, 'ctPeople', { displayName: 'Alex', workPhone: '+100' }, undefined, 'a');
    addContactRecord(doc, local, 'ctPeople', { displayName: 'Alex', workPhone: '+200' }, undefined, 'b');
    addContactRecord(doc, local, 'ctPeople', { displayName: 'Alex', workPhone: '+300' }, undefined, 'c');
    const manager = history(doc, 'directory');
    contactGesture(doc, 'directory', o => editContacts(doc, local, [['ctPeople', 'a', 'workPhone', '+150']], o), tupleKey(['ctPeople', 'a', 'workPhone']));
    contactGesture(doc, 'directory', o => editContacts(doc, local, [['ctPeople', 'b', 'company', 'Other Co']], o), tupleKey(['ctPeople', 'b', 'company']));
    contactGesture(doc, 'directory', o => editContacts(doc, local, [['ctPeople', 'c', 'workPhone', '+350']], o), tupleKey(['ctPeople', 'c', 'workPhone']));
    mergeContacts(doc, remote, 'a', 'b');
    mergeContacts(doc, remote, 'b', 'c');

    const survivor = projectContacts(doc).people[0].id;
    expect(survivor).toBe('a');
    expect(projectContacts(doc).people[0].workPhone).toBe('+350');

    stepContactField(manager, tupleKey(['ctPeople', survivor, 'workPhone']), false);
    expect(projectContacts(doc).people[0]).toMatchObject({ workPhone: '+150', company: 'Other Co' });

    stepContactField(manager, tupleKey(['ctPeople', survivor, 'workPhone']), true);
    expect(projectContacts(doc).people[0]).toMatchObject({ workPhone: '+350', company: 'Other Co' });
  } finally { doc.destroy(); }
});
