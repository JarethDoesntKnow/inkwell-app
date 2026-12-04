import fc from 'fast-check';
import { expect, test } from 'vitest';
import * as Y from 'yjs';
import { tupleKey } from '@inkwell/shared/kernel';
import {
  addContactRecord, collectContacts, editContacts, mergeContacts, previewContactMerge,
  projectContacts, restoreContactsArchive,
} from '@inkwell/shared/modules/contacts';

const runs = {
  numRuns: Number(process.env.FUZZ_RUNS ?? 150),
  ...(process.env.FUZZ_SEED ? { seed: Number(process.env.FUZZ_SEED) } : {}),
};
const replica = (writer: string, clock = 0) => ({ writer, clock });
const clone = (doc: Y.Doc) => {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  return copy;
};

test('BUG 3a (Critical Privacy): undoing a merge after a phone edit flips allowPublicPhone back to true on an unapproved phone', () => {
  const doc = new Y.Doc();
  const w1 = replica('w1'), w2 = replica('w2');
  const mergeOrigin = Symbol('merge');
  const undo = new Y.UndoManager(
    [doc.getMap('ctPeople'), doc.getMap('ctPersonForwards')],
    { trackedOrigins: new Set([mergeOrigin]), captureTimeout: 0 },
  );
  try {
    // Create b first (allowPublicPhone: false), then a (allowPublicPhone: true on +1-555-PUBLIC)
    addContactRecord(doc, w1, 'ctPeople', { displayName: 'Alex', workPhone: '+1-555-PUBLIC', allowPublicPhone: false }, undefined, 'b');
    addContactRecord(doc, w1, 'ctPeople', { displayName: 'Alex', workPhone: '+1-555-PUBLIC', allowPublicPhone: true }, undefined, 'a');
    mergeContacts(doc, w1, 'a', 'b', mergeOrigin);
    expect(projectContacts(doc).byPerson.get('a')?.allowPublicPhone).toBe(true);

    // Peer edits phone to an unapproved private number while merged -> effective permission drops to false
    editContacts(doc, w2, [['ctPeople', 'a', 'workPhone', '+1-555-PRIVATE']]);
    expect(projectContacts(doc).byPerson.get('a')?.workPhone).toBe('+1-555-PRIVATE');
    expect(projectContacts(doc).byPerson.get('a')?.allowPublicPhone).toBe(false);

    // Undo the merge -> 'a' is unmerged (aliases.length === 1) with workPhone === '+1-555-PRIVATE'.
    // Nobody ever approved '+1-555-PRIVATE'; allowPublicPhone must stay false!
    undo.undo();
    const personA = projectContacts(doc).byPerson.get('a')!;
    expect(personA.workPhone).toBe('+1-555-PRIVATE');
    expect(personA.allowPublicPhone).toBe(false);
  } finally { undo.destroy(); doc.destroy(); }
});

test('BUG 3b (Critical Privacy): concurrent phone edit and public permission approval on an unmerged person exposes the unapproved phone', () => {
  const base = new Y.Doc();
  const seed = replica('seed');
  try {
    addContactRecord(base, seed, 'ctPeople', { displayName: 'Casey', workPhone: '+1-555-OFFICE', allowPublicPhone: false }, undefined, 'a');
    const peerApprove = clone(base);
    const peerEdit = clone(base);
    try {
      // Peer 1 approves '+1-555-OFFICE'
      editContacts(peerApprove, replica('p-approve', 5), [['ctPeople', 'a', 'allowPublicPhone', true]]);
      // Peer 2 concurrently changes phone to '+1-555-PERSONAL' while allowPublicPhone is false
      editContacts(peerEdit, replica('p-edit', 10), [['ctPeople', 'a', 'workPhone', '+1-555-PERSONAL']]);
      Y.applyUpdate(peerApprove, Y.encodeStateAsUpdate(peerEdit));
      const person = projectContacts(peerApprove).byPerson.get('a')!;
      expect(person.workPhone).toBe('+1-555-PERSONAL');
      expect(person.allowPublicPhone).toBe(false);
    } finally { peerApprove.destroy(); peerEdit.destroy(); }
  } finally { base.destroy(); }
});

test('BUG 3c (Critical Privacy): later phone/email edit on a single person leaves allowPublicPhone/allowPublicEmail true on the unapproved value through archive restore', () => {
  const doc = new Y.Doc();
  const w = replica('w');
  try {
    addContactRecord(doc, w, 'ctPeople', {
      displayName: 'Dana', workPhone: '+1-555-APPROVED', workEmail: 'pub@example.test',
      allowPublicPhone: true, allowPublicEmail: true,
    }, undefined, 'a');
    editContacts(doc, w, [
      ['ctPeople', 'a', 'workPhone', '+1-555-UNAPPROVED'],
      ['ctPeople', 'a', 'workEmail', 'private@example.test'],
    ]);
    const restored = new Y.Doc();
    try {
      restoreContactsArchive(restored, collectContacts(doc));
      const person = projectContacts(restored).byPerson.get('a')!;
      expect(person.workPhone).toBe('+1-555-UNAPPROVED');
      expect(person.workEmail).toBe('private@example.test');
      expect(person.allowPublicPhone).toBe(false);
      expect(person.allowPublicEmail).toBe(false);
    } finally { restored.destroy(); }
  } finally { doc.destroy(); }
});

test('BUG 3d (Critical Privacy): pre-round-2 archive with legacy allowPublicPhone on merged survivor stays true after later phone edit', () => {
  const doc = new Y.Doc();
  try {
    const people = doc.getMap('ctPeople');
    const forwards = doc.getMap('ctPersonForwards');
    people.set(tupleKey(['a', 'exists', crypto.randomUUID()]), { v: true, t: 1, writer: 'legacy' });
    people.set(tupleKey(['a', 'displayName', crypto.randomUUID()]), { v: 'Legacy', t: 1, writer: 'legacy' });
    people.set(tupleKey(['a', 'workPhone', crypto.randomUUID()]), { v: '+1-555-OLD', t: 1, writer: 'legacy' });
    people.set(tupleKey(['a', 'allowPublicPhone', crypto.randomUUID()]), { v: true, t: 2, writer: 'legacy' });
    people.set(tupleKey(['b', 'exists', crypto.randomUUID()]), { v: true, t: 1, writer: 'legacy' });
    people.set(tupleKey(['b', 'displayName', crypto.randomUUID()]), { v: 'Legacy', t: 1, writer: 'legacy' });
    people.set(tupleKey(['b', 'workPhone', crypto.randomUUID()]), { v: '+1-555-OLD', t: 1, writer: 'legacy' });
    forwards.set(tupleKey(['a', 'b', crypto.randomUUID()]), { v: true, t: 3, writer: 'legacy' });

    editContacts(doc, replica('editor', 5), [['ctPeople', 'a', 'workPhone', '+1-555-NEW-UNAPPROVED']]);
    const merged = projectContacts(doc).byPerson.get('a')!;
    expect(merged.workPhone).toBe('+1-555-NEW-UNAPPROVED');
    expect(merged.allowPublicPhone).toBe(false);
  } finally { doc.destroy(); }
});

test('BUG 3 property (fast-check): public permission flag never ends up true on an unapproved phone across merge, undo, later edit, and archive restore', () => {
  fc.assert(fc.property(
    fc.string({ minLength: 1, maxLength: 16 }),
    fc.string({ minLength: 1, maxLength: 16 }),
    fc.string({ minLength: 1, maxLength: 16 }),
    fc.boolean(),
    fc.boolean(),
    (phone1, phone2, phone3, doMerge, doUndoMerge) => {
      fc.pre(phone1 !== phone3 && phone2 !== phone3);
      const doc = new Y.Doc();
      const w1 = replica('w1'), w2 = replica('w2');
      const mergeOrigin = Symbol('merge');
      const undo = new Y.UndoManager(
        [doc.getMap('ctPeople'), doc.getMap('ctPersonForwards')],
        { trackedOrigins: new Set([mergeOrigin]), captureTimeout: 0 },
      );
      try {
        const approvedPhones = new Set<string>();
        addContactRecord(doc, w1, 'ctPeople', { displayName: 'B', workPhone: phone2, allowPublicPhone: false }, undefined, 'b');
        addContactRecord(doc, w1, 'ctPeople', { displayName: 'A', workPhone: phone1, allowPublicPhone: true }, undefined, 'a');
        approvedPhones.add(phone1);

        if (doMerge) mergeContacts(doc, w1, 'a', 'b', mergeOrigin);
        editContacts(doc, w2, [['ctPeople', 'a', 'workPhone', phone3]]);
        if (doMerge && doUndoMerge) undo.undo();

        const restored = new Y.Doc();
        try {
          restoreContactsArchive(restored, collectContacts(doc));
          for (const person of projectContacts(restored).people) {
            if (person.allowPublicPhone) {
              expect(approvedPhones.has(person.workPhone)).toBe(true);
            }
          }
        } finally { restored.destroy(); }
      } finally { undo.destroy(); doc.destroy(); }
    },
  ), runs);
});

test('BUG 7 (CT16): previewContactMerge.version must change when assignments on either merged contact change while the preview is open', () => {
  const doc = new Y.Doc();
  const w = replica('w');
  try {
    doc.getMap('characters').set('char-1', { id: 'char-1', name: 'HERO', actor: '', description: '' });
    const a = addContactRecord(doc, w, 'ctPeople', { displayName: 'Sam' }, undefined, 'a');
    const b = addContactRecord(doc, w, 'ctPeople', { displayName: 'Sam' }, undefined, 'b');
    const before = previewContactMerge(projectContacts(doc), a, b)!;
    expect(before).not.toBeNull();
    expect(before.casting).toHaveLength(0);

    addContactRecord(doc, replica('peer'), 'ctCasting', {
      personId: b, characterId: 'char-1', kind: 'principal', startDate: null, endDate: null,
    });
    const after = previewContactMerge(projectContacts(doc), a, b)!;
    expect(after.casting).toHaveLength(1);
    expect(after.version).not.toBe(before.version);
  } finally { doc.destroy(); }
});
