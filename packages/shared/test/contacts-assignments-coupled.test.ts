import { expect, test } from 'vitest';
import * as Y from 'yjs';
import type { Replica } from '@inkwell/shared/kernel';
import {
  addContactRecord, editContacts, previewContactMerge, projectContacts, updateContactAssignment,
} from '@inkwell/shared/modules/contacts';

const replica = (writer: string, clock = 0): Replica => ({ writer, clock, persist() {} });
const clone = (doc: Y.Doc) => {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  return copy;
};

test('updateContactAssignment keeps departmentId and placement.parentId coupled on live and unavailable crew records', () => {
  const base = new Y.Doc();
  const w = replica('seed');
  try {
    const person = addContactRecord(base, w, 'ctPeople', { displayName: 'Jordan' });
    const cam = addContactRecord(base, w, 'ctDepartments', { name: 'Camera' });
    const grip = addContactRecord(base, w, 'ctDepartments', { name: 'Grip' });
    const sound = addContactRecord(base, w, 'ctDepartments', { name: 'Sound' });
    const crew = addContactRecord(base, w, 'ctCrew', {
      personId: person, departmentId: cam, job: 'Boom Op', startDate: '2026-05-01', endDate: '2026-05-10',
    });

    const a = clone(base), b = clone(base);
    try {
      // Peer A moves crew to Grip and tombstones it; Peer B concurrently moves crew to Sound
      updateContactAssignment(a, replica('peer-a', 20), 'ctCrew', crew, { departmentId: grip });
      editContacts(a, replica('peer-a', 21), [['ctCrew', crew, 'exists', false]]);
      updateContactAssignment(b, replica('peer-b', 15), 'ctCrew', crew, { departmentId: sound });
      Y.applyUpdate(a, Y.encodeStateAsUpdate(b));

      // Resolving departmentId on the unavailable record via updateContactAssignment updates placement atomically
      updateContactAssignment(a, replica('resolver', 30), 'ctCrew', crew, { departmentId: sound });
      editContacts(a, replica('restorer', 35), [['ctCrew', crew, 'exists', true]]);

      const restored = projectContacts(a).crew.find(row => row.id === crew)!;
      expect(restored.departmentId).toBe(sound);
      expect(restored.placement?.parentId).toBe(sound);
      expect(restored.warnings).not.toContain('Incomplete crew assignment');
      expect(restored.warnings).not.toContain('Conflicting departmentId');
      expect(restored.warnings).not.toContain('Conflicting placement');
    } finally { a.destroy(); b.destroy(); }
  } finally { base.destroy(); }
});

test('updateContactAssignment repairs mismatched placement and rejects inverted dates', () => {
  const doc = new Y.Doc();
  const w = replica('seed');
  try {
    const person = addContactRecord(doc, w, 'ctPeople', { displayName: 'Alex' });
    const cam = addContactRecord(doc, w, 'ctDepartments', { name: 'Camera' });
    const sound = addContactRecord(doc, w, 'ctDepartments', { name: 'Sound' });
    const crew = addContactRecord(doc, w, 'ctCrew', {
      personId: person, departmentId: cam, job: 'Mixer', startDate: '2026-05-01', endDate: '2026-05-10',
    });

    // Simulate a mismatched placement (e.g. from legacy/concurrent raw write)
    editContacts(doc, replica('raw', 10), [['ctCrew', crew, 'placement', { parentId: sound, rank: 'a0' }]]);
    expect(projectContacts(doc).crew.find(row => row.id === crew)?.warnings).toContain('Incomplete crew assignment');

    // Updating departmentId repairs placement.parentId even when departmentId itself did not change
    updateContactAssignment(doc, replica('fix', 20), 'ctCrew', crew, { departmentId: cam });
    const repaired = projectContacts(doc).crew.find(row => row.id === crew)!;
    expect(repaired.departmentId).toBe(cam);
    expect(repaired.placement?.parentId).toBe(cam);
    expect(repaired.warnings).not.toContain('Incomplete crew assignment');

    // Rejects inverted date range when updating startDate or endDate individually
    expect(() => updateContactAssignment(doc, replica('bad', 30), 'ctCrew', crew, { startDate: '2026-06-01' }))
      .toThrow('End date must be on or after start date.');
    expect(() => updateContactAssignment(doc, replica('bad', 31), 'ctCrew', crew, { endDate: '2026-04-01' }))
      .toThrow('End date must be on or after start date.');
  } finally { doc.destroy(); }
});

test('previewContactMerge.version invalidates when casting or crew assignments or their referenced labels change', () => {
  const doc = new Y.Doc();
  const w = replica('seed');
  try {
    doc.getMap('characters').set('char-1', { id: 'char-1', name: 'LEAD', actor: '', description: '' });
    const dept = addContactRecord(doc, w, 'ctDepartments', { name: 'Camera' });
    const a = addContactRecord(doc, w, 'ctPeople', { displayName: 'Taylor' }, undefined, 'a');
    const b = addContactRecord(doc, w, 'ctPeople', { displayName: 'Taylor' }, undefined, 'b');

    const v0 = previewContactMerge(projectContacts(doc), a, b)!.version;
    const crewId = addContactRecord(doc, w, 'ctCrew', { personId: a, departmentId: dept, job: 'Operator', startDate: null, endDate: null });
    const v1 = previewContactMerge(projectContacts(doc), a, b)!.version;
    expect(v1).not.toBe(v0);

    updateContactAssignment(doc, w, 'ctCrew', crewId, { job: 'DP' });
    const v2 = previewContactMerge(projectContacts(doc), a, b)!.version;
    expect(v2).not.toBe(v1);

    editContacts(doc, w, [['ctDepartments', dept, 'name', 'Camera & Lens']]);
    const v3 = previewContactMerge(projectContacts(doc), a, b)!.version;
    expect(v3).not.toBe(v2);

    const castId = addContactRecord(doc, w, 'ctCasting', { personId: b, characterId: 'char-1', kind: 'principal', startDate: null, endDate: null });
    const v4 = previewContactMerge(projectContacts(doc), a, b)!.version;
    expect(v4).not.toBe(v3);

    doc.getMap('characters').set('char-1', { id: 'char-1', name: 'PROTAGONIST', actor: '', description: '' });
    const v5 = previewContactMerge(projectContacts(doc), a, b)!.version;
    expect(v5).not.toBe(v4);

    editContacts(doc, w, [['ctCasting', castId, 'exists', false]]);
    const v6 = previewContactMerge(projectContacts(doc), a, b)!.version;
    expect(v6).not.toBe(v5);
  } finally { doc.destroy(); }
});
