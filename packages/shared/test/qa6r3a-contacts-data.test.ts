import fc from 'fast-check';
import { expect, test } from 'vitest';
import * as Y from 'yjs';
import {
  applyOfflineReplay, canonicalJson, compareBytewise, extractOfflineReplay,
} from '@inkwell/shared/kernel';
import {
  addSheetRow, createCallSheet, duplicateCallSheets, editCallSheet, projectCallSheets,
} from '@inkwell/shared/modules/call-sheets';
import {
  addContactRecord, collectContacts, contactsRestoreScope, contactText, duplicateContacts,
  editContacts, mergeContacts, projectContacts, restoreContactsArchive,
} from '@inkwell/shared/modules/contacts';
import { createSchedule, createShootDay, editSchedule, projectSchedule } from '@inkwell/shared/modules/shooting-schedule';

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

const semantic = (doc: Y.Doc) => {
  const dir = projectContacts(doc);
  return canonicalJson({
    people: dir.people.map(({ id, aliases, displayName, company, workPhone, workEmail, archived, allowPublicPhone, allowPublicEmail, warnings, notes }) => ({
      id, aliases, displayName, company, workPhone, workEmail, archived, allowPublicPhone, allowPublicEmail, warnings, notes,
    })),
    tombstones: dir.tombstones,
    hiddenConflicts: dir.hiddenConflicts.map(({ map, id, label, warnings }) => ({ map, id, label, warnings })),
    departments: dir.departments.map(({ id, name, placement, warnings }) => ({ id, name, placement, warnings })),
    crew: dir.crew.map(({ id, personId, departmentId, job, startDate, endDate, warnings }) => ({ id, personId, departmentId, job, startDate, endDate, warnings })),
    casting: dir.casting.map(({ id, personId, characterId, kind, startDate, endDate, warnings }) => ({ id, personId, characterId, kind, startDate, endDate, warnings })),
  });
};

test('CT1/CT3/CT13: merge chains, merge undo, archive/tombstone, and unseen peer alias edits converge without resurrection or silent loss', () => {
  fc.assert(fc.property(
    fc.shuffledSubarray(['p-a', 'p-b', 'p-c', 'p-d'], { minLength: 4, maxLength: 4 }),
    fc.constantFrom('displayName', 'company', 'workPhone', 'workEmail', 'archived'),
    fc.shuffledSubarray([0, 1, 2], { minLength: 3, maxLength: 3 }),
    fc.boolean(),
    ([id1, id2, id3, id4], field, deliveryOrder, tombstoneViaAlias) => {
      const base = new Y.Doc();
      const seed = replica('seed');
      try {
        for (const [idx, id] of [id1, id2, id3, id4].entries()) {
          addContactRecord(base, seed, 'ctPeople', { displayName: 'Same Name', company: 'Co-' + idx }, undefined, id);
        }
        const dept = addContactRecord(base, seed, 'ctDepartments', { name: 'Camera' });
        const crewOn4 = addContactRecord(base, seed, 'ctCrew', { personId: id4, departmentId: dept, job: 'AC', startDate: null, endDate: null });

        const merger = clone(base);
        const unseenPeer = clone(base);
        const undoablePeer = clone(base);
        const mergeOrigin = Symbol('merge-chain');
        const undoManager = new Y.UndoManager(
          [merger.getMap('ctPeople'), merger.getMap('ctPersonForwards')],
          { trackedOrigins: new Set([mergeOrigin]), captureTimeout: 0 },
        );
        try {
          // Chain of merges: id1-id2, id2-id3, id3-id4
          mergeContacts(merger, replica('m1'), id1, id2, mergeOrigin);
          undoManager.stopCapturing();
          mergeContacts(merger, replica('m1'), id2, id3, mergeOrigin);
          undoManager.stopCapturing();
          mergeContacts(merger, replica('m1'), id3, id4, mergeOrigin);
          undoManager.stopCapturing();

          const survivor = [id1, id2, id3, id4].sort(compareBytewise)[0];
          const largestAlias = [id1, id2, id3, id4].sort(compareBytewise)[3];
          expect(projectContacts(merger).people).toHaveLength(1);
          expect(projectContacts(merger).people[0].id).toBe(survivor);
          expect(projectContacts(merger).crew.find(r => r.id === crewOn4)?.personId).toBe(survivor);

          // Unseen peer (has not seen the merge) edits field on id4 and adds a crew assignment on id3
          const peerVal = field === 'archived' ? true : 'unseen-peer-value';
          editContacts(unseenPeer, replica('peer-unseen'), [['ctPeople', id4, field, peerVal]]);
          const peerCrew = addContactRecord(unseenPeer, replica('peer-unseen'), 'ctCrew', {
            personId: id3, departmentId: dept, job: 'Focus Puller', startDate: null, endDate: null,
          });

          // Merger edits the same field on survivor
          const localVal = field === 'archived' ? false : 'merger-local-value';
          editContacts(merger, replica('m1-edit'), [['ctPeople', survivor, field, localVal]]);

          // UndoablePeer independently creates a cyclic forward id4 -> id1
          editContacts(undoablePeer, replica('p-cycle'), [['ctPersonForwards', id4, id1, true]]);

          // Deliver in arbitrary order and verify exact convergence
          const updates = [
            Y.encodeStateAsUpdate(merger),
            Y.encodeStateAsUpdate(unseenPeer),
            Y.encodeStateAsUpdate(undoablePeer),
          ];
          const docA = clone(base), docB = clone(base);
          try {
            for (const i of deliveryOrder) Y.applyUpdate(docA, updates[i]);
            for (const i of [...deliveryOrder].reverse()) Y.applyUpdate(docB, updates[i]);
            expect(semantic(docA)).toBe(semantic(docB));

            const proj = projectContacts(docA);
            expect(proj.people).toHaveLength(1);
            const merged = proj.people[0];
            expect(merged.id).toBe(survivor);
            expect(merged.warnings).toContain('Conflicting ' + field);
            expect(proj.crew.find(r => r.id === crewOn4)?.personId).toBe(survivor);
            expect(proj.crew.find(r => r.id === peerCrew)?.personId).toBe(survivor);

            // Resolve conflict on survivor, verify warning clears, then undo resolution and verify conflict returns
            const resolveOrigin = Symbol('resolve');
            const resolveUndo = new Y.UndoManager(docA.getMap('ctPeople'), { trackedOrigins: new Set([resolveOrigin]), captureTimeout: 0 });
            try {
              editContacts(docA, replica('resolver'), [['ctPeople', survivor, field, localVal]], resolveOrigin);
              expect(projectContacts(docA).byPerson.get(survivor)?.warnings).not.toContain('Conflicting ' + field);
              resolveUndo.undo();
              expect(projectContacts(docA).byPerson.get(survivor)?.warnings).toContain('Conflicting ' + field);
            } finally { resolveUndo.destroy(); }

            // Tombstone merged class via survivor or alias: must never resurrect under another alias
            const target = tombstoneViaAlias ? largestAlias : survivor;
            editContacts(docA, replica('tombstoner'), [['ctPeople', target, 'exists', false]]);
            const afterTombstone = projectContacts(docA);
            expect(afterTombstone.people).toHaveLength(0);
            expect(afterTombstone.tombstones.map(t => t.id)).toEqual([survivor]);
            expect(afterTombstone.hiddenConflicts.find(h => h.map === 'ctPeople' && h.id === survivor)?.warnings).toContain('Conflicting ' + field);

            // Restore from tombstone: full merge class returns
            editContacts(docA, replica('restorer'), [['ctPeople', survivor, 'exists', true]]);
            expect(projectContacts(docA).people).toHaveLength(1);
            expect(projectContacts(docA).people[0].id).toBe(survivor);
          } finally { docA.destroy(); docB.destroy(); }

          // Undo last merge edge on merger (id3-id4): only that session's edge is removed, peer's crew stays
          Y.applyUpdate(merger, Y.encodeStateAsUpdate(unseenPeer));
          undoManager.undo();
          const afterUndo = projectContacts(merger);
          expect(afterUndo.people).toHaveLength(2);
          expect(afterUndo.crew.find(r => r.id === crewOn4)?.personId).toBe(id4);
          expect(afterUndo.crew.find(r => r.id === peerCrew)?.personId).toBe([id1, id2, id3].sort(compareBytewise)[0]);
        } finally {
          undoManager.destroy();
          merger.destroy();
          unseenPeer.destroy();
          undoablePeer.destroy();
        }
      } finally { base.destroy(); }
    },
  ), runs);
});

test('CT2/CT4/CT5/CT9/CT14/CT15: complex directory with merges, tombstones, conflicts, overlaps, Call Sheet links survives archive restore, duplication, and scoped offline replay', () => {
  fc.assert(fc.property(
    fc.string({ minLength: 1, maxLength: 30 }).filter(s => s.trim().length > 0),
    fc.string({ minLength: 1, maxLength: 30 }),
    (noteA, noteB) => {
      const source = new Y.Doc();
      const w = replica('seed');
      try {
        source.getMap('characters').set('char-1', { id: 'char-1', name: 'ELENA', actor: 'Legacy Elena Actor', description: '' });
        source.getMap('characters').set('char-2', { id: 'char-2', name: 'MARCUS', actor: 'Legacy Marcus Actor', description: '' });

        const p1 = addContactRecord(source, w, 'ctPeople', { displayName: 'Jordan', workPhone: '+1-555-0101', archived: false }, undefined, 'p-1');
        const p2 = addContactRecord(source, w, 'ctPeople', { displayName: 'Jordan', workPhone: '+1-555-0102', archived: false }, undefined, 'p-2');
        const pTomb = addContactRecord(source, w, 'ctPeople', { displayName: 'Removed Person', workPhone: '+1-555-0199' }, undefined, 'p-3');
        editContacts(source, w, [['ctPeople', pTomb, 'exists', false]]);
        source.getText(contactText(p1)).insert(0, noteA);
        source.getText(contactText(p2)).insert(0, noteB);

        const dept1 = addContactRecord(source, w, 'ctDepartments', { name: 'Camera' });
        const dept2 = addContactRecord(source, w, 'ctDepartments', { name: 'Sound' });

        addContactRecord(source, w, 'ctCasting', { personId: p1, characterId: 'char-1', kind: 'principal', startDate: '2026-06-01', endDate: '2026-06-10' });
        addContactRecord(source, w, 'ctCasting', { personId: p2, characterId: 'char-1', kind: 'double', startDate: '2026-06-05', endDate: '2026-06-15' });
        addContactRecord(source, w, 'ctCasting', { personId: p1, characterId: 'missing-char-id', kind: 'voice', startDate: null, endDate: null });
        addContactRecord(source, w, 'ctCrew', { personId: p2, departmentId: dept1, job: 'Operator', startDate: null, endDate: null });

        mergeContacts(source, w, p1, p2);

        const branchL = clone(source), branchR = clone(source);
        editContacts(branchL, replica('left'), [['ctPeople', p1, 'company', 'Left Co']]);
        editContacts(branchR, replica('right'), [['ctPeople', p2, 'company', 'Right Co']]);
        Y.applyUpdate(source, Y.encodeStateAsUpdate(branchL));
        Y.applyUpdate(source, Y.encodeStateAsUpdate(branchR));
        branchL.destroy();
        branchR.destroy();

        const schedId = createSchedule(source, w, 'Main', []);
        const dayId = createShootDay(source, w, schedId, 'Day 1', 'America/Toronto', undefined, { date: '2026-06-05' });
        const day = projectSchedule(source).days.find(d => d.id === dayId)!;
        const sheetId = createCallSheet(source, w, day);
        const recipId = addSheetRow(source, w, sheetId, 'csRecipients', {
          displayName: 'Jordan Copied',
          contactId: p2,
          phone: '+1-555-0102',
          call: { minute: 390, dayOffset: 0, fold: null },
        });

        expect(source.getMap('characters').get('char-1')).toMatchObject({ actor: 'Legacy Elena Actor' });

        // 1. Archive round-trip
        const archive = collectContacts(source);
        const restored = new Y.Doc();
        try {
          restored.getMap('characters').set('char-1', { id: 'char-1', name: 'ELENA', actor: 'Legacy Elena Actor', description: '' });
          restored.getMap('characters').set('char-2', { id: 'char-2', name: 'MARCUS', actor: 'Legacy Marcus Actor', description: '' });
          restoreContactsArchive(restored, archive);
          expect(semantic(restored)).toBe(semantic(source));
        } finally { restored.destroy(); }

        // 2. Project duplication shares contact IDs across Contacts & Call Sheets
        const dup = new Y.Doc();
        try {
          dup.getMap('characters').set('char-1', { id: 'char-1', name: 'ELENA', actor: 'Legacy Elena Actor', description: '' });
          dup.getMap('characters').set('char-2', { id: 'char-2', name: 'MARCUS', actor: 'Legacy Marcus Actor', description: '' });
          const namespaces = new Map<string, Map<string, string>>();
          const allocate = (ns: string, oldId: string, preferred?: string) => {
            let map = namespaces.get(ns);
            if (!map) namespaces.set(ns, map = new Map());
            let next = map.get(oldId);
            if (!next) { next = preferred ?? crypto.randomUUID(); map.set(oldId, next); }
            return next;
          };
          const orphanMap = new Map<string, string>();
          const remapOrphan = (id: string) => {
            let next = orphanMap.get(id);
            if (!next) { next = crypto.randomUUID(); orphanMap.set(id, next); }
            return next;
          };
          const chars = projectContacts(source).characters;
          duplicateContacts(source, dup, (oldId, next) => allocate('contacts', oldId, next), id => chars.has(id) ? id : remapOrphan(id));
          duplicateCallSheets(
            source, dup, new Map(),
            id => allocate('schedule', id),
            undefined, remapOrphan,
            id => allocate('contacts', id),
          );

          const dupDir = projectContacts(dup);
          const dupSheets = projectCallSheets(dup);
          const mappedP1 = allocate('contacts', p1);
          const mappedP2 = allocate('contacts', p2);
          const mappedTomb = allocate('contacts', pTomb);
          expect(dupDir.people).toHaveLength(1);
          expect(dupDir.people[0].id).toBe(mappedP1);
          expect(dupDir.people[0].aliases).toEqual([mappedP1, mappedP2]);
          expect(dupDir.people[0].warnings).toContain('Conflicting company');
          expect(dupDir.tombstones.map(t => t.id)).toEqual([mappedTomb]);
          expect(dupDir.casting.filter(c => c.warnings.includes('Overlapping cast assignments'))).toHaveLength(2);
          expect(dupDir.casting.filter(c => c.warnings.includes('Missing character'))).toHaveLength(1);
          expect(dupDir.crew).toHaveLength(1);
          expect(dupDir.crew[0].personId).toBe(mappedP1);
          expect(dupDir.departments.map(d => d.name)).toEqual(['Camera', 'Sound']);
          const dupRecip = dupSheets.sheets[0].recipients[0];
          expect(dupRecip.id).not.toBe(recipId);
          expect(dupRecip.contactId).toBe(mappedP2);
          expect(dupDir.resolution.get(dupRecip.contactId!)).toBe(mappedP1);
          expect(dupRecip.call).toEqual({ minute: 390, dayOffset: 0, fold: null });
          expect(dept2).toBeTruthy();
        } finally { dup.destroy(); }

        // 3. CT14: Offline replay filter drops stale Contacts edits/notes while retaining Schedule & Call Sheet edits
        const vector = Y.encodeStateVector(source);
        const offline = clone(source);
        try {
          editContacts(offline, replica('off'), [['ctPeople', p1, 'company', 'STALE-CONTACT-EDIT']]);
          offline.getText(contactText(p1)).insert(0, 'STALE-NOTE:');
          editSchedule(offline, replica('off'), [['scDays', dayId, 'unit', 'Second Unit']]);
          editCallSheet(offline, replica('off'), [['csSheets', sheetId, 'title', 'Offline Title']]);

          const dirty = {
            maps: Object.fromEntries(['ctPeople', 'scDays', 'csSheets'].map(name => [
              name, [...offline.getMap(name).keys()].filter(key => !source.getMap(name).has(key)),
            ])),
            texts: [contactText(p1)],
          };
          const pending = extractOfflineReplay(offline, dirty, [contactsRestoreScope], vector);
          expect(pending.dropped).toBe(true);
          expect(pending.replay).not.toBeNull();

          const fresh = clone(source);
          try {
            restoreContactsArchive(fresh, archive);
            applyOfflineReplay(fresh, pending.replay!);
            expect(projectContacts(fresh).byPerson.get(p1)?.company).not.toBe('STALE-CONTACT-EDIT');
            expect(fresh.getText(contactText(p1)).toString()).toBe(noteA);
            expect(projectSchedule(fresh).days.find(d => d.id === dayId)?.unit).toBe('Second Unit');
            expect(projectCallSheets(fresh).sheets.find(s => s.id === sheetId)?.title).toBe('Offline Title');
          } finally { fresh.destroy(); }
        } finally { offline.destroy(); }
      } finally { source.destroy(); }
    },
  ), runs);
});
