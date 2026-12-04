import fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import * as Y from 'yjs';
import { registerHasConflict, tupleKey, type Replica } from '@inkwell/shared/kernel';
import {
  addContactRecord,
  collectContacts,
  contactsCsv,
  contactText,
  editContacts,
  mergeContacts,
  previewContactMerge,
  projectContacts,
  restoreContactsArchive,
} from '@inkwell/shared/modules/contacts';
import {
  addSheetRow,
  callSheetCsv,
  createCallSheet,
  daySource,
  editCallSheet,
  projectCallSheets,
  publicCallSheet,
  publicContactBasis,
  readCallSheetRegisters,
} from '@inkwell/shared/modules/call-sheets';
import { createSchedule, createShootDay, projectSchedule } from '@inkwell/shared/modules/shooting-schedule';

const SENTINEL_PRIVATE_PHONE_A = '+1-555-SENTINEL-PRIV-A';
const SENTINEL_PRIVATE_EMAIL_A = 'sentinel-priv-a@private.test';
const SENTINEL_PUBLIC_PHONE_B = '+1-555-SENTINEL-PUB-B';
const SENTINEL_PUBLIC_EMAIL_B = 'sentinel-pub-b@public.test';
const SENTINEL_NOTES_A = 'SENTINEL-PRODUCTION-NOTES-A';
const SENTINEL_NOTES_B = 'SENTINEL-PRODUCTION-NOTES-B';
const SENTINEL_PRIVATE_SHEET_NOTES = 'SENTINEL-SHEET-PRIVATE-NOTES';
const SENTINEL_OTHER_RECIPIENT_PHONE = '+1-555-SENTINEL-OTHER-RECIP';
const SENTINEL_OTHER_RECIPIENT_EMAIL = 'sentinel-other-recip@private.test';
const SENTINEL_UNAPPROVED_PHONE = '+1-555-SENTINEL-UNAPPROVED-CARD';

function makeReplica(writer: string, clock = 0): Replica {
  return { writer, clock };
}

function makeCallSheetFixture(doc: Y.Doc, replica: Replica) {
  // builder: createSchedule requires its 4th argument (docIds: readonly string[]).
  const scheduleId = createSchedule(doc, replica, 'Main Schedule', []);
  const dayId = createShootDay(doc, replica, scheduleId, 'Day 1', 'America/Los_Angeles', undefined, {
    date: '2026-08-15',
  });
  const day = projectSchedule(doc, new Map()).days.find(d => d.id === dayId)!;
  const sheetId = createCallSheet(doc, replica, day);
  doc.getText(`pptext:${tupleKey(['callsheets', sheetId, 'privateNotes'])}`).insert(0, SENTINEL_PRIVATE_SHEET_NOTES);
  doc.getText(`pptext:${tupleKey(['callsheets', sheetId, 'notices'])}`).insert(0, 'APPROVED-PUBLIC-NOTICE');
  return { scheduleId, dayId, sheetId, source: daySource(day) };
}

describe('CT6 CT7 CT16: privacy sentinels across merges, merge undo, conflict resolution, and archive restore', () => {
  test('public call sheets exclude directory sentinels across merge, merge undo, conflict resolution, and archive restore', () => {
    const doc = new Y.Doc();
    const coordA = makeReplica('coord-a');
    const coordB = makeReplica('coord-b');
    try {
      const { sheetId } = makeCallSheetFixture(doc, coordA);

      // Person A: unapproved private details (smaller ID so A survives merge)
      const personA = addContactRecord(doc, coordA, 'ctPeople', {
        displayName: 'Alex Private',
        workPhone: SENTINEL_PRIVATE_PHONE_A,
        workEmail: SENTINEL_PRIVATE_EMAIL_A,
        company: 'SENTINEL-COMPANY-A',
        allowPublicPhone: false,
        allowPublicEmail: false,
      }, undefined, '00000000-0000-4000-8000-000000000001');
      doc.getText(contactText(personA)).insert(0, SENTINEL_NOTES_A);

      // Person B: approved public details
      const personB = addContactRecord(doc, coordB, 'ctPeople', {
        displayName: 'Alex Public',
        workPhone: SENTINEL_PUBLIC_PHONE_B,
        workEmail: SENTINEL_PUBLIC_EMAIL_B,
        company: 'SENTINEL-COMPANY-B',
        allowPublicPhone: true,
        allowPublicEmail: true,
      }, undefined, '00000000-0000-4000-8000-000000000002');
      doc.getText(contactText(personB)).insert(0, SENTINEL_NOTES_B);

      // Raise A's phone/email logical clock so A's unapproved values win the merge
      editContacts(doc, coordA, [
        ['ctPeople', personA, 'workPhone', SENTINEL_PRIVATE_PHONE_A],
        ['ctPeople', personA, 'workEmail', SENTINEL_PRIVATE_EMAIL_A],
      ]);

      // Recipient 1 (target) and Recipient 2 (other recipient with private sentinels)
      const recip1 = addSheetRow(doc, coordA, sheetId, 'csRecipients', {
        displayName: 'Recipient One',
        department: 'Camera',
        job: 'DP',
        phone: '+1-555-RECIP-ONE-PRIV',
        email: 'recip-one-priv@private.test',
        contactId: personA,
      });
      addSheetRow(doc, coordA, sheetId, 'csRecipients', {
        displayName: 'Recipient Two',
        department: 'Sound',
        job: 'Mixer',
        phone: SENTINEL_OTHER_RECIPIENT_PHONE,
        email: SENTINEL_OTHER_RECIPIENT_EMAIL,
        contactId: personB,
      });

      // Public contact card 1: explicitly approved with Person B's approved public values
      const approvedCard = addSheetRow(doc, coordA, sheetId, 'csPublicContacts', {
        contactId: personB,
        label: 'Production Office',
        phone: SENTINEL_PUBLIC_PHONE_B,
        email: SENTINEL_PUBLIC_EMAIL_B,
        approved: false,
      });
      const regs = readCallSheetRegisters(doc).maps.get('csPublicContacts')!;
      editCallSheet(doc, coordA, [
        ['csPublicContacts', approvedCard, 'approved', true],
        ['csPublicContacts', approvedCard, 'approval', {
          label: 'Production Office',
          phone: SENTINEL_PUBLIC_PHONE_B,
          email: SENTINEL_PUBLIC_EMAIL_B,
          basis: publicContactBasis(regs, approvedCard),
        }],
      ]);

      // Public contact card 2: unapproved card with sentinel phone
      addSheetRow(doc, coordA, sheetId, 'csPublicContacts', {
        contactId: personA,
        label: 'Unapproved Card',
        phone: SENTINEL_UNAPPROVED_PHONE,
        email: SENTINEL_PRIVATE_EMAIL_A,
        approved: false,
      });

      const assertPublicClean = (stage: string) => {
        const sheet = projectCallSheets(doc).sheets.find(s => s.id === sheetId)!;
        const general = publicCallSheet(sheet, 1, null)!;
        const recipient = publicCallSheet(sheet, 1, recip1)!;
        const generalJson = JSON.stringify(general);
        const recipientJson = JSON.stringify(recipient);
        for (const payload of [generalJson, recipientJson]) {
          expect(payload, `${stage}: private phone A`).not.toContain(SENTINEL_PRIVATE_PHONE_A);
          expect(payload, `${stage}: private email A`).not.toContain(SENTINEL_PRIVATE_EMAIL_A);
          expect(payload, `${stage}: notes A`).not.toContain(SENTINEL_NOTES_A);
          expect(payload, `${stage}: notes B`).not.toContain(SENTINEL_NOTES_B);
          expect(payload, `${stage}: private sheet notes`).not.toContain(SENTINEL_PRIVATE_SHEET_NOTES);
          expect(payload, `${stage}: other recipient phone`).not.toContain(SENTINEL_OTHER_RECIPIENT_PHONE);
          expect(payload, `${stage}: other recipient email`).not.toContain(SENTINEL_OTHER_RECIPIENT_EMAIL);
          expect(payload, `${stage}: unapproved card`).not.toContain(SENTINEL_UNAPPROVED_PHONE);
          expect(payload, `${stage}: recip1 personal phone`).not.toContain('+1-555-RECIP-ONE-PRIV');
          expect(payload, `${stage}: recip1 personal email`).not.toContain('recip-one-priv@private.test');
          expect(payload, `${stage}: approved public phone`).toContain(SENTINEL_PUBLIC_PHONE_B);
          expect(payload, `${stage}: approved public email`).toContain(SENTINEL_PUBLIC_EMAIL_B);
        }
        expect(generalJson, `${stage}: general hides recipient`).not.toContain('Recipient One');
        expect(recipientJson, `${stage}: recipient shows own name`).toContain('Recipient One');
        expect(recipientJson, `${stage}: recipient hides other name`).not.toContain('Recipient Two');
      };

      assertPublicClean('initial');

      // Snapshot archive before merge for later archive restore check
      const archiveBeforeMerge = collectContacts(doc);

      // 1. Merge A + B: surviving phone/email are A's unapproved values -> permissions MUST reset to false
      const mergeOrigin = Symbol('merge');
      const preview = previewContactMerge(projectContacts(doc), personA, personB)!;
      expect(preview.resetPublicPhone).toBe(true);
      expect(preview.resetPublicEmail).toBe(true);
      const undo = new Y.UndoManager([doc.getMap('ctPeople'), doc.getMap('ctPersonForwards')], {
        trackedOrigins: new Set([mergeOrigin]),
      });
      mergeContacts(doc, coordA, personA, personB, mergeOrigin);
      const merged = projectContacts(doc).byPerson.get(personA)!;
      expect(merged.workPhone).toBe(SENTINEL_PRIVATE_PHONE_A);
      expect(merged.allowPublicPhone).toBe(false);
      expect(merged.allowPublicEmail).toBe(false);
      assertPublicClean('after-merge');

      // 2. Undo the merge -> A stays unapproved, B returns to approved, public call sheet stays clean
      undo.undo();
      const afterUndo = projectContacts(doc);
      expect(afterUndo.people).toHaveLength(2);
      expect(afterUndo.byPerson.get(personA)?.allowPublicPhone).toBe(false);
      expect(afterUndo.byPerson.get(personB)?.allowPublicPhone).toBe(true);
      assertPublicClean('after-merge-undo');

      // 3. Conflict resolution on merged person & on public contact card
      mergeContacts(doc, coordA, personA, personB);
      // Concurrent edits on workPhone (offline fork)
      const fork = new Y.Doc();
      Y.applyUpdate(fork, Y.encodeStateAsUpdate(doc));
      editContacts(doc, coordA, [['ctPeople', personA, 'workPhone', '+1-555-SENTINEL-CONFLICT-1']]);
      editContacts(fork, coordB, [['ctPeople', personA, 'workPhone', '+1-555-SENTINEL-CONFLICT-2']]);
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(fork));
      fork.destroy();
      expect(registerHasConflict(projectContacts(doc).byPerson.get(personA)?.fields.get('workPhone'))).toBe(true);
      // Resolve conflict on personA
      editContacts(doc, coordA, [['ctPeople', personA, 'workPhone', '+1-555-SENTINEL-CONFLICT-2']]);
      expect(projectContacts(doc).byPerson.get(personA)?.allowPublicPhone).toBe(false);
      assertPublicClean('after-conflict-resolution');

      // Modifying an approved public contact card invalidates approval automatically
      editCallSheet(doc, coordA, [['csPublicContacts', approvedCard, 'phone', SENTINEL_PRIVATE_PHONE_A]]);
      const sheetAfterCardEdit = projectCallSheets(doc).sheets.find(s => s.id === sheetId)!;
      const publicAfterCardEdit = JSON.stringify(publicCallSheet(sheetAfterCardEdit, 1, null));
      expect(publicAfterCardEdit).not.toContain(SENTINEL_PRIVATE_PHONE_A);
      expect(publicAfterCardEdit).not.toContain('Production Office');

      // 4. Archive restore restores Contacts cleanly without leaking sentinels into public Call Sheets
      restoreContactsArchive(doc, archiveBeforeMerge);
      const afterRestore = projectContacts(doc);
      expect(afterRestore.people).toHaveLength(2);
      expect(afterRestore.byPerson.get(personA)?.allowPublicPhone).toBe(false);
      const publicAfterRestore = JSON.stringify(publicCallSheet(projectCallSheets(doc).sheets.find(s => s.id === sheetId)!, 1, null));
      expect(publicAfterRestore).not.toContain(SENTINEL_PRIVATE_PHONE_A);
      expect(publicAfterRestore).not.toContain(SENTINEL_PRIVATE_EMAIL_A);
      expect(publicAfterRestore).not.toContain(SENTINEL_NOTES_A);
      expect(publicAfterRestore).not.toContain(SENTINEL_NOTES_B);
      expect(publicAfterRestore).not.toContain(SENTINEL_PRIVATE_SHEET_NOTES);

      undo.destroy();
    } finally {
      doc.destroy();
    }
  });

  test('CT7: Contacts CSV and Call Sheet CSV omit work phone/email by default and neutralize formulas in every column', () => {
    const doc = new Y.Doc();
    const replica = makeReplica('csv-test');
    try {
      const deptId = addContactRecord(doc, replica, 'ctDepartments', { name: '\uff1dSUM(A1:A2)' });
      const personId = addContactRecord(doc, replica, 'ctPeople', {
        displayName: '  =HYPERLINK("http://evil.test","Click")',
        workPhone: '+1-555-SENTINEL-CSV-PHONE',
        workEmail: '@evil.example.test',
        company: '-cmd|"/C calc"',
      });
      addContactRecord(doc, replica, 'ctCrew', {
        personId,
        departmentId: deptId,
        job: '+1+1',
        startDate: null,
        endDate: null,
      });

      const dir = projectContacts(doc);
      const defaultCsv = contactsCsv(dir);
      expect(defaultCsv).not.toContain('SENTINEL-CSV-PHONE');
      expect(defaultCsv).not.toContain('@evil.example.test');
      expect(defaultCsv).toContain("\"'  =HYPERLINK");
      expect(defaultCsv).toContain("'+1+1");
      expect(defaultCsv).toContain("'\uff1dSUM");

      const fullCsv = contactsCsv(dir, { phone: true, email: true });
      expect(fullCsv).toContain("'+1-555-SENTINEL-CSV-PHONE");
      expect(fullCsv).toContain("'@evil.example.test");

      // Call Sheet recipients CSV omits personal phone/email by default
      const { sheetId } = makeCallSheetFixture(doc, replica);
      addSheetRow(doc, replica, sheetId, 'csRecipients', {
        displayName: '=1+1',
        department: 'Sound',
        job: '@Mixer',
        phone: '+1-555-SENTINEL-CS-PHONE',
        email: 'sentinel-cs-email@private.test',
      });
      const sheet = projectCallSheets(doc).sheets.find(s => s.id === sheetId)!;
      const defaultSheetCsv = callSheetCsv(sheet, 'recipients', false);
      expect(defaultSheetCsv).not.toContain('SENTINEL-CS-PHONE');
      expect(defaultSheetCsv).not.toContain('sentinel-cs-email@private.test');
      expect(defaultSheetCsv).toContain("'=1+1");
      expect(defaultSheetCsv).toContain("'@Mixer");
    } finally {
      doc.destroy();
    }
  });
});

describe('CT3 (#7): two coordinators, one offline, converge when both resolve the same conflict differently', () => {
  test('divergent conflict resolutions converge deterministically in both delivery orders and flag the new conflict', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 40 }),
        fc.string({ minLength: 1, maxLength: 40 }),
        fc.string({ minLength: 1, maxLength: 40 }),
        fc.string({ minLength: 1, maxLength: 40 }),
        (initial, editA, editB, third) => {
          fc.pre(editA !== editB && editA !== initial && editB !== initial);
          const docA = new Y.Doc();
          const docB = new Y.Doc();
          const repA = makeReplica('coord-alpha');
          const repB = makeReplica('coord-beta');
          try {
            const personId = addContactRecord(docA, repA, 'ctPeople', {
              displayName: 'Pat Coordinator',
              workPhone: initial,
            });
            Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA));

            // Step 1: create initial conflict while offline
            editContacts(docA, repA, [['ctPeople', personId, 'workPhone', editA]]);
            editContacts(docB, repB, [['ctPeople', personId, 'workPhone', editB]]);
            const u1A = Y.encodeStateAsUpdate(docA);
            const u1B = Y.encodeStateAsUpdate(docB);
            Y.applyUpdate(docA, u1B);
            Y.applyUpdate(docB, u1A);

            expect(registerHasConflict(projectContacts(docA).byPerson.get(personId)?.fields.get('workPhone'))).toBe(true);
            expect(registerHasConflict(projectContacts(docB).byPerson.get(personId)?.fields.get('workPhone'))).toBe(true);

            // Step 2: Coordinator A goes offline; A resolves to editA, B resolves differently to editB
            const choiceA = editA;
            const choiceB = editB;
            editContacts(docA, repA, [['ctPeople', personId, 'workPhone', choiceA]]);
            editContacts(docB, repB, [['ctPeople', personId, 'workPhone', choiceB]]);

            // Step 3: Reconnect in both delivery orders on fresh clones to verify order independence
            const orderAB = new Y.Doc();
            const orderBA = new Y.Doc();
            const stateA = Y.encodeStateAsUpdate(docA);
            const stateB = Y.encodeStateAsUpdate(docB);
            Y.applyUpdate(orderAB, stateA);
            Y.applyUpdate(orderAB, stateB);
            Y.applyUpdate(orderBA, stateB);
            Y.applyUpdate(orderBA, stateA);

            const projAB = projectContacts(orderAB).byPerson.get(personId)!;
            const projBA = projectContacts(orderBA).byPerson.get(personId)!;
            expect(projAB.workPhone).toBe(projBA.workPhone);
            expect([choiceA, choiceB]).toContain(projAB.workPhone);
            // Both divergent resolutions are preserved as a new conflict, never silently dropped
            expect(registerHasConflict(projAB.fields.get('workPhone'))).toBe(true);
            expect(registerHasConflict(projBA.fields.get('workPhone'))).toBe(true);

            // Step 4: Final resolution on one replica clears the conflict on both
            editContacts(orderAB, repA, [['ctPeople', personId, 'workPhone', third]]);
            Y.applyUpdate(orderBA, Y.encodeStateAsUpdate(orderAB));
            expect(projectContacts(orderAB).byPerson.get(personId)!.workPhone).toBe(third);
            expect(projectContacts(orderBA).byPerson.get(personId)!.workPhone).toBe(third);
            expect(registerHasConflict(projectContacts(orderAB).byPerson.get(personId)!.fields.get('workPhone'))).toBe(false);
            expect(registerHasConflict(projectContacts(orderBA).byPerson.get(personId)!.fields.get('workPhone'))).toBe(false);

            orderAB.destroy();
            orderBA.destroy();
          } finally {
            docA.destroy();
            docB.destroy();
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  test('divergent conflict resolutions on a merged contact converge across aliases', () => {
    const docA = new Y.Doc();
    const docB = new Y.Doc();
    const repA = makeReplica('coord-a');
    const repB = makeReplica('coord-b');
    try {
      const p1 = addContactRecord(docA, repA, 'ctPeople', { displayName: 'Jordan', workEmail: 'one@example.test' });
      const p2 = addContactRecord(docA, repA, 'ctPeople', { displayName: 'Jordan', workEmail: 'two@example.test' });
      mergeContacts(docA, repA, p1, p2);
      Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA));

      const survivor = projectContacts(docA).resolution.get(p1)!;
      expect(registerHasConflict(projectContacts(docA).byPerson.get(survivor)?.fields.get('workEmail'))).toBe(true);

      // Coordinator A (offline) picks one@example.test; Coordinator B (online) picks two@example.test
      editContacts(docA, repA, [['ctPeople', survivor, 'workEmail', 'one@example.test']]);
      editContacts(docB, repB, [['ctPeople', survivor, 'workEmail', 'two@example.test']]);

      Y.applyUpdate(docA, Y.encodeStateAsUpdate(docB));
      Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA));

      const finalA = projectContacts(docA).byPerson.get(survivor)!;
      const finalB = projectContacts(docB).byPerson.get(survivor)!;
      expect(finalA.workEmail).toBe(finalB.workEmail);
      expect(registerHasConflict(finalA.fields.get('workEmail'))).toBe(true);
      expect(registerHasConflict(finalB.fields.get('workEmail'))).toBe(true);

      // Single final resolution clears both
      editContacts(docB, repB, [['ctPeople', survivor, 'workEmail', 'final@example.test']]);
      Y.applyUpdate(docA, Y.encodeStateAsUpdate(docB));
      expect(projectContacts(docA).byPerson.get(survivor)!.workEmail).toBe('final@example.test');
      expect(registerHasConflict(projectContacts(docA).byPerson.get(survivor)!.fields.get('workEmail'))).toBe(false);
    } finally {
      docA.destroy();
    }
  });
});

describe('CT10 (#6): malformed live data cannot crash Contacts or Call Sheets readers/exports', () => {
  test('hostile keys, wrong types, cyclic forwards, and corrupt legacy maps survive projection and CSV export', () => {
    const doc = new Y.Doc();
    try {
      const people = doc.getMap('ctPeople');
      people.set('not-json', { v: 'bad', t: 1, writer: 'x' });
      people.set('["__proto__","displayName","00000000-0000-4000-8000-000000000001"]', { v: 'Proto', t: 1, writer: 'x' });
      people.set('["constructor","exists","00000000-0000-4000-8000-000000000002"]', { v: true, t: 1, writer: 'x' });
      people.set('["p1","workPhone","00000000-0000-4000-8000-000000000003"]', { v: { nested: [1, 2, 3] }, t: NaN, writer: 'x' });
      people.set('["p1","exists","00000000-0000-4000-8000-000000000004"]', null);
      people.set('["p1","unknownField","00000000-0000-4000-8000-000000000005"]', { v: 'ignored', t: 1, writer: 'x' });

      // Wrong-type root for production notes (Y.Map instead of Y.Text)
      const badNotes = doc.getMap(contactText('p1'));
      badNotes.set('corrupt', [1, 2, 3]);

      // Cyclic merge forwards + dangling references
      const forwards = doc.getMap('ctPersonForwards');
      forwards.set(tupleKey(['p1', 'p2', '00000000-0000-4000-8000-000000000010']), { v: true, t: 1, writer: 'x' });
      forwards.set(tupleKey(['p2', 'p1', '00000000-0000-4000-8000-000000000011']), { v: true, t: 1, writer: 'x' });
      forwards.set(tupleKey(['p1', 'p1', '00000000-0000-4000-8000-000000000012']), { v: true, t: 1, writer: 'x' });
      forwards.set('bad-forward-key', 'not-an-op');

      // Corrupt legacy characters map
      const chars = doc.getMap('characters');
      chars.set('broken', null);
      chars.set('__proto__', { id: '__proto__', name: 123, actor: { bad: true } });

      // Corrupt crew/casting/departments
      doc.getMap('ctCrew').set('["c1","placement","00000000-0000-4000-8000-000000000020"]', { v: { parentId: 42, rank: null }, t: 1, writer: 'x' });
      doc.getMap('ctCasting').set('["k1","kind","00000000-0000-4000-8000-000000000021"]', { v: 'invalid-kind', t: 1, writer: 'x' });

      // Valid record alongside malformed entries still projects cleanly
      const replica = makeReplica('clean');
      const validId = addContactRecord(doc, replica, 'ctPeople', { displayName: 'Surviving Contact', workPhone: '+1-555-0100' });

      const projected = projectContacts(doc);
      expect(projected.invalid).toBeGreaterThan(0);
      expect(projected.byPerson.get(validId)?.displayName).toBe('Surviving Contact');
      const csv = contactsCsv(projected);
      expect(csv).toContain('Surviving Contact');
      expect(csv).not.toContain('+1-555-0100');

      // Malformed Call Sheets data alongside Contacts
      doc.getMap('csSheets').set('bad', { v: null });
      doc.getMap('csPublicContacts').set('["pc1","approval","00000000-0000-4000-8000-000000000030"]', { v: 'not-an-object', t: 1, writer: 'x' });
      const cs = projectCallSheets(doc);
      expect(cs.invalid).toBeGreaterThan(0);
    } finally {
      doc.destroy();
    }
  });
});
