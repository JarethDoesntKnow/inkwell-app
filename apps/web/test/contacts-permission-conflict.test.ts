import { describe, expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { registerHasConflict } from '@inkwell/shared/kernel';
import { addContactRecord, editContacts, mergeContacts, projectContacts } from '@inkwell/shared/modules/contacts';

vi.mock('../src/lib/store.js', () => ({
  useStore: Object.assign(() => ({ projectId: 'p1', projects: [{ id: 'p1', role: 'owner' }] }), {
    getState: () => ({ projectId: 'p1', projects: [{ id: 'p1', role: 'owner' }] }),
  }),
}));

const { isPermissionDialogStale, permissionVersion } = await import('../src/modules/contacts/View.js');

describe('Item 3: Permission dialog staleness compares against open-time versions', () => {
  for (const kind of [
    { field: 'allowPublicPhone' as const, valueField: 'workPhone' as const, approvedField: 'publicPhoneApproved' as const, initial: '+1-555-KEEP-ALLOW', peer: '+1-555-PEER-NEW' },
    { field: 'allowPublicEmail' as const, valueField: 'workEmail' as const, approvedField: 'publicEmailApproved' as const, initial: 'keep@example.test', peer: 'peer@example.test' },
  ]) {
    test(`Keep current ${kind.field}: Allowed is not stale on open, goes stale on peer edits, and resolves conflict on confirm`, () => {
      const doc = new Y.Doc();
      const fork = new Y.Doc();
      try {
        const repA = { writer: 'writer-a', clock: 0 };
        const repZ = { writer: 'writer-z', clock: 50 };
        const personId = addContactRecord(doc, repA, 'ctPeople', {
          displayName: 'Keep Allowed Person',
          [kind.valueField]: kind.initial,
        });
        Y.applyUpdate(fork, Y.encodeStateAsUpdate(doc));
        editContacts(doc, repA, [['ctPeople', personId, kind.field, false]]);
        editContacts(fork, repZ, [
          ['ctPeople', personId, kind.field, true],
          ['ctPeople', personId, kind.approvedField, kind.initial],
        ]);
        Y.applyUpdate(doc, Y.encodeStateAsUpdate(fork));

        const initialPerson = projectContacts(doc).byPerson.get(personId)!;
        expect(initialPerson[kind.field]).toBe(true);
        expect(registerHasConflict(initialPerson.fields.get(kind.field))).toBe(true);

        const opened = {
          personId: initialPerson.id,
          field: kind.field,
          version: permissionVersion(initialPerson, kind.field),
          seenValue: initialPerson[kind.valueField],
        };

        // Nothing changed since opening: dialog must NOT be stale even though person[field] is already true
        expect(isPermissionDialogStale(opened, initialPerson)).toBe(false);

        // Confirming Keep writes a superseding op resolving the conflict with approved value === seenValue
        const confirmedDoc = new Y.Doc();
        try {
          Y.applyUpdate(confirmedDoc, Y.encodeStateAsUpdate(doc));
          editContacts(confirmedDoc, { writer: 'writer-confirm', clock: 0 }, [
            ['ctPeople', personId, kind.field, true],
            ['ctPeople', personId, kind.approvedField, opened.seenValue],
          ]);
          const resolved = projectContacts(confirmedDoc).byPerson.get(personId)!;
          expect(registerHasConflict(resolved.fields.get(kind.field))).toBe(false);
          expect(resolved[kind.field]).toBe(true);
          expect(resolved.fields.get(kind.approvedField)?.[0]?.v).toBe(kind.initial);
        } finally {
          confirmedDoc.destroy();
        }

        // Peer changing the value makes it stale — even if changed back (A -> B -> A)
        const abaDoc = new Y.Doc();
        try {
          Y.applyUpdate(abaDoc, Y.encodeStateAsUpdate(doc));
          editContacts(abaDoc, { writer: 'writer-peer', clock: 0 }, [['ctPeople', personId, kind.valueField, kind.peer]]);
          expect(isPermissionDialogStale(opened, projectContacts(abaDoc).byPerson.get(personId))).toBe(true);
          editContacts(abaDoc, { writer: 'writer-peer', clock: 1 }, [['ctPeople', personId, kind.valueField, kind.initial]]);
          expect(isPermissionDialogStale(opened, projectContacts(abaDoc).byPerson.get(personId))).toBe(true);
        } finally {
          abaDoc.destroy();
        }

        // Peer changing the permission makes it stale
        const permDoc = new Y.Doc();
        try {
          Y.applyUpdate(permDoc, Y.encodeStateAsUpdate(doc));
          editContacts(permDoc, { writer: 'writer-peer', clock: 0 }, [['ctPeople', personId, kind.field, false]]);
          expect(isPermissionDialogStale(opened, projectContacts(permDoc).byPerson.get(personId))).toBe(true);
        } finally {
          permDoc.destroy();
        }

        // Peer merging another person into this person makes it stale
        const mergeDoc = new Y.Doc();
        try {
          Y.applyUpdate(mergeDoc, Y.encodeStateAsUpdate(doc));
          const otherId = addContactRecord(mergeDoc, { writer: 'writer-peer', clock: 0 }, 'ctPeople', { displayName: 'Other' });
          mergeContacts(mergeDoc, { writer: 'writer-peer', clock: 1 }, personId, otherId);
          const mergedProj = projectContacts(mergeDoc);
          const survivor = mergedProj.byPerson.get(mergedProj.resolution.get(personId) ?? personId);
          expect(isPermissionDialogStale(opened, survivor)).toBe(true);
        } finally {
          mergeDoc.destroy();
        }
      } finally {
        fork.destroy();
        doc.destroy();
      }
    });
  }
});
