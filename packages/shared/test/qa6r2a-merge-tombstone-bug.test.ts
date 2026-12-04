import { expect, test } from 'vitest';
import * as Y from 'yjs';
import { addContactRecord, editContacts, mergeContacts, projectContacts } from '@inkwell/shared/modules/contacts';

test('tombstoning the surviving ID of a merged contact tombstones the merged contact instead of resurrecting it under an alias', () => {
  const doc = new Y.Doc();
  const replica = { writer: 'coordinator', clock: 0 };
  try {
    addContactRecord(doc, replica, 'ctPeople', { displayName: 'Alice' }, undefined, 'a');
    addContactRecord(doc, replica, 'ctPeople', { displayName: 'Bob' }, undefined, 'b');
    mergeContacts(doc, replica, 'a', 'b');
    expect(projectContacts(doc).people.map(p => p.id)).toEqual(['a']);

    // Tombstone the merged person via its surviving ID; editContacts supersedes exists across ['a', 'b'].
    editContacts(doc, replica, [['ctPeople', 'a', 'exists', false]]);

    const after = projectContacts(doc);
    // Expected: the merged person is tombstoned (no live person whose merged exists register is false).
    // Actual bug: projectContacts checks per-alias exists, so alias 'b' resurrects the merged person
    // even though after.people[0].fields.get('exists')[0].v === false and warnings is [].
    expect(after.people).toEqual([]);
    expect(after.tombstones).toHaveLength(1);
  } finally { doc.destroy(); }
});
