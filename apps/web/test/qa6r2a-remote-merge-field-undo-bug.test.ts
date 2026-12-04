import { expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { tupleKey } from '@inkwell/shared/kernel';
import { addContactRecord, editContacts, mergeContacts, projectContacts } from '@inkwell/shared/modules/contacts';
import { contactGesture, history, stepContactField } from '../src/modules/contacts/history.js';

vi.mock('../src/modules/contacts/model.js', () => ({ mayEditContacts: () => true }));
vi.mock('../src/kernel/sync/index.js', () => ({ peek: () => undefined }));

test('focused field Undo on a merged person undoes the latest local edit on a merged alias instead of skipping it or undoing an older survivor edit', () => {
  const doc = new Y.Doc(), peer = new Y.Doc();
  const local = { writer: 'local', clock: 0 }, remote = { writer: 'remote', clock: 0 };
  try {
    addContactRecord(doc, local, 'ctPeople', { displayName: 'Alex', workPhone: '+100' }, undefined, 'a');
    addContactRecord(doc, local, 'ctPeople', { displayName: 'Alex', workPhone: '+200' }, undefined, 'b');
    const manager = history(doc, 'directory');

    // Mirror View.tsx: each single-field write tags fieldKey with tupleKey([map, id, field]).
    contactGesture(doc, 'directory', o => editContacts(doc, local, [['ctPeople', 'a', 'workPhone', '+150']], o),
      tupleKey(['ctPeople', 'a', 'workPhone']));
    contactGesture(doc, 'directory', o => editContacts(doc, local, [['ctPeople', 'b', 'workPhone', '+250']], o),
      tupleKey(['ctPeople', 'b', 'workPhone']));

    // Remote peer merges 'a' and 'b'; survivor is 'a', displaying winning phone '+250' (from alias 'b').
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
    mergeContacts(peer, remote, 'a', 'b');
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer));

    const merged = projectContacts(doc).people[0];
    expect(merged.id).toBe('a');
    expect(merged.workPhone).toBe('+250');

    // View.tsx passes undoField('ctPeople', person.id, 'workPhone') -> stepContactField(manager, tupleKey(['ctPeople', 'a', 'workPhone']), false).
    stepContactField(manager, tupleKey(['ctPeople', merged.id, 'workPhone']), false);

    // Expected: '+250' (latest local edit on the merged person's workPhone) is undone, leaving '+150'.
    // Actual bug: stepContactField skips alias 'b' and silently undoes '+150' on 'a', leaving '+250' displayed!
    const after = projectContacts(doc).people[0];
    expect(after.workPhone).toBe('+150');
  } finally { doc.destroy(); peer.destroy(); }
});
