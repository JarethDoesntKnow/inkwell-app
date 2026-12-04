import fc from 'fast-check';
import { expect, test } from 'vitest';
import * as Y from 'yjs';
import { registerHeads } from '@inkwell/shared/kernel';
import {
  addContactRecord, editContacts, mergeContacts, projectContacts, updateContactAssignment,
} from '@inkwell/shared/modules/contacts';

const runs = { numRuns: Number(process.env.FUZZ_RUNS ?? 150) };
const writer = (id: string) => ({ writer: id, clock: 0 });
const clone = (source: Y.Doc) => {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(source));
  return doc;
};

test('all delivery orders keep independent edits, cycle edges, and assignment IDs through merge undo', () => {
  fc.assert(fc.property(
    fc.shuffledSubarray([0, 1, 2], { minLength: 3, maxLength: 3 }),
    fc.constantFrom('Alex', 'Ålex', '艾丽克斯', '__proto__'),
    fc.integer({ min: 1, max: 999 }),
    (order, name, suffix) => {
      const base = new Y.Doc();
      const seed = writer('seed');
      const ids = ['a|%', 'b\t', 'constructor'];
      for (const id of ids) addContactRecord(base, seed, 'ctPeople', { displayName: name }, undefined, id);
      expect(projectContacts(base).people).toHaveLength(3);
      const existing = addContactRecord(base, seed, 'ctCasting', {
        personId: ids[1], characterId: 'uncast', kind: 'principal', startDate: null, endDate: null,
      });
      const peers = ids.map(() => clone(base));
      const origin = Symbol('local merge');
      const undo = new Y.UndoManager(peers[0].getMap('ctPersonForwards'), { trackedOrigins: new Set([origin]) });
      try {
        const replicas = ids.map(writer);
        updateContactAssignment(peers[0], replicas[0], 'ctCasting', existing, { startDate: '2026-11-30' });
        updateContactAssignment(peers[1], replicas[1], 'ctCasting', existing, { endDate: '2026-11-29' });
        editContacts(peers[0], replicas[0], [['ctPeople', ids[0], 'workPhone', '+1 ' + suffix]]);
        editContacts(peers[2], replicas[2], [['ctPeople', ids[2], 'displayName', name + ' renamed']]);
        const remote = addContactRecord(peers[2], replicas[2], 'ctCasting', {
          personId: ids[2], characterId: 'second-missing', kind: 'double', startDate: null, endDate: null,
        });
        for (const [index, peer] of peers.entries()) {
          mergeContacts(peer, replicas[index], ids[index], ids[(index + 1) % 3], index === 0 ? origin : undefined);
        }
        const vector = Y.encodeStateVector(base);
        const updates = peers.map(peer => Y.encodeStateAsUpdate(peer, vector));
        for (const index of order) for (const doc of [base, ...peers]) Y.applyUpdate(doc, updates[index]);
        const merged = projectContacts(base);
        expect(merged.people).toHaveLength(1);
        expect(merged.people[0]).toMatchObject({ id: ids[0], displayName: name + ' renamed', workPhone: '+1 ' + suffix, aliases: ids });
        expect(merged.casting.find(row => row.id === existing)).toMatchObject({
          personId: ids[0], storedPersonId: ids[1], startDate: '2026-11-30', endDate: '2026-11-29',
          warnings: ['Reversed date range', 'Missing character'],
        });
        expect(merged.casting.find(row => row.id === remote)).toMatchObject({ personId: ids[0], storedPersonId: ids[2] });
        undo.undo();
        const undoUpdate = Y.encodeStateAsUpdate(peers[0], Y.encodeStateVector(base));
        for (const doc of [base, ...peers.slice(1)]) Y.applyUpdate(doc, undoUpdate);
        for (const doc of [base, ...peers]) {
          expect(doc.getMap('ctPersonForwards').size).toBe(2);
          expect(projectContacts(doc).casting).toEqual(merged.casting);
        }
      } finally {
        undo.destroy();
        for (const doc of [base, ...peers]) doc.destroy();
      }
    },
  ), runs);
});

test('a later edit to a merged contact resolves both observed field heads and retains their history', () => {
  fc.assert(fc.property(fc.uniqueArray(fc.string({ minLength: 1, maxLength: 15 }), { minLength: 3, maxLength: 3 }),
    ([first, second, corrected]) => {
      const doc = new Y.Doc();
      const replica = writer('owner');
      try {
        addContactRecord(doc, replica, 'ctPeople', { displayName: 'Alex', workPhone: first }, undefined, 'a');
        addContactRecord(doc, replica, 'ctPeople', { displayName: 'Alex', workPhone: second }, undefined, 'b');
        mergeContacts(doc, replica, 'a', 'b');
        expect(projectContacts(doc).people[0].warnings).toContain('Conflicting workPhone');

        editContacts(doc, replica, [['ctPeople', 'a', 'workPhone', corrected]]);
        const [person] = projectContacts(doc).people;
        expect(person.workPhone).toBe(corrected);
        expect(person.fields.get('workPhone')?.map(version => version.v)).toEqual([corrected, second, first]);
        expect(registerHeads(person.fields.get('workPhone')!).map(version => version.v)).toEqual([corrected]);
        expect(person.warnings).not.toContain('Conflicting workPhone');
      } finally { doc.destroy(); }
    },
  ), runs);
});

test('concurrent department renames keep both writes and flag the conflict in the directory', () => {
  const doc = new Y.Doc();
  const department = addContactRecord(doc, writer('seed'), 'ctDepartments', { name: 'Sound' });
  const peer = clone(doc);
  try {
    editContacts(doc, writer('left'), [['ctDepartments', department, 'name', 'Production Sound']]);
    editContacts(peer, writer('right'), [['ctDepartments', department, 'name', 'Location Sound']]);
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer));
    expect(doc.getMap('ctDepartments').size).toBe(5);
    expect(projectContacts(doc).byDepartment.get(department)).toMatchObject({
      name: 'Location Sound', warnings: ['Conflicting name'],
    });
  } finally { peer.destroy(); doc.destroy(); }
});

test('relinking an unresolved assignment keeps its ID and flags inclusive overlap after a rename', () => {
  const doc = new Y.Doc();
  const replica = writer('editor');
  try {
    const legacy = { id: 'mia', name: 'MIA', actor: 'Legacy performer' };
    const location = { id: 'stage', name: 'STAGE', address: 'Legacy address' };
    doc.getMap('characters').set('MIA', legacy);
    doc.getMap('locations').set('STAGE', location);
    const person = addContactRecord(doc, replica, 'ctPeople', { displayName: 'Alex' });
    const department = addContactRecord(doc, replica, 'ctDepartments', { name: 'Sound' });
    const crew = addContactRecord(doc, replica, 'ctCrew', {
      personId: person, departmentId: department, job: 'Mixer', startDate: null, endDate: null,
    });
    const cast = addContactRecord(doc, replica, 'ctCasting', {
      personId: person, characterId: 'missing', kind: 'double', startDate: '2026-11-28', endDate: '2026-11-30',
    });
    const principal = addContactRecord(doc, replica, 'ctCasting', {
      personId: person, characterId: legacy.id, kind: 'principal', startDate: '2026-11-30', endDate: null,
    });
    expect(projectContacts(doc).casting.find(row => row.id === cast)?.warnings).toContain('Missing character');
    editContacts(doc, replica, [['ctPeople', person, 'displayName', 'Álex Renamed']]);
    updateContactAssignment(doc, replica, 'ctCasting', cast, { characterId: legacy.id });
    const view = projectContacts(doc);
    expect(view.people[0]).toMatchObject({ id: person, displayName: 'Álex Renamed' });
    expect(view.crew[0]).toMatchObject({ id: crew, personId: person, departmentId: department });
    expect(new Set(view.casting.map(row => row.id))).toEqual(new Set([cast, principal]));
    for (const row of view.casting) {
      expect(row).toMatchObject({ personId: person, characterId: legacy.id, warnings: ['Overlapping cast assignments'] });
    }
    expect(doc.getMap('characters').get('MIA')).toEqual(legacy);
    expect(doc.getMap('locations').get('STAGE')).toEqual(location);
  } finally { doc.destroy(); }
});
