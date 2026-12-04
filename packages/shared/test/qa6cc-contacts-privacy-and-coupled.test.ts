import fc from 'fast-check';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { describe, expect, test } from 'vitest';
import * as Y from 'yjs';
import { registerHasConflict, tupleKey } from '@inkwell/shared/kernel';
import {
  addSheetRow, callSheetLines, callSheetPdf, createCallSheet, editCallSheet, projectCallSheets, publicCallSheet,
  publicContactBasis,
} from '@inkwell/shared/modules/call-sheets';
import { createSchedule, createShootDay, projectSchedule } from '@inkwell/shared/modules/shooting-schedule';
import {
  addContactRecord, collectContacts, duplicateContacts, editContacts, mergeContacts, previewContactMerge,
  projectContacts, readContactsRegisters, restoreContactsArchive, updateContactAssignment,
} from '@inkwell/shared/modules/contacts';

const replica = (writer: string, clock = 0) => ({ writer, clock });
const cloneDoc = (doc: Y.Doc) => {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  return copy;
};

function extractPdfStrings(pdfBytes: Uint8Array): string {
  const raw = Buffer.from(pdfBytes).toString('latin1');
  const chunks: string[] = [raw];
  const streamRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let match: RegExpExecArray | null;
  while ((match = streamRe.exec(raw)) !== null) {
    try {
      const inflated = inflateSync(Buffer.from(match[1], 'latin1')).toString('utf8');
      chunks.push(inflated);
    } catch {
      chunks.push(match[1]);
    }
  }
  return chunks.join('\n');
}

describe('qa6cc Fix 3: public phone/email eligibility across every path', () => {
  test('approve -> change -> change-back, re-approve new value -> change back, and toggle off/on', () => {
    const doc = new Y.Doc();
    const w = replica('w-main');
    try {
      const SENTINEL_A = '+1-555-SENTINEL-A-1001';
      const SENTINEL_B = '+1-555-SENTINEL-B-2002';
      const SENTINEL_C = '+1-555-SENTINEL-C-3003';
      const MAIL_A = 'sentinel-a@example.test';
      const MAIL_B = 'sentinel-b@example.test';

      const id = addContactRecord(doc, w, 'ctPeople', {
        displayName: 'Morgan Taylor',
        workPhone: SENTINEL_A,
        workEmail: MAIL_A,
        allowPublicPhone: false,
        allowPublicEmail: false,
      });

      // Initially unapproved
      expect(projectContacts(doc).byPerson.get(id)?.allowPublicPhone).toBe(false);
      expect(projectContacts(doc).byPerson.get(id)?.allowPublicEmail).toBe(false);

      // Approve SENTINEL_A and MAIL_A
      editContacts(doc, w, [
        ['ctPeople', id, 'allowPublicPhone', true],
        ['ctPeople', id, 'publicPhoneApproved', SENTINEL_A],
        ['ctPeople', id, 'allowPublicEmail', true],
        ['ctPeople', id, 'publicEmailApproved', MAIL_A],
      ]);
      expect(projectContacts(doc).byPerson.get(id)?.allowPublicPhone).toBe(true);
      expect(projectContacts(doc).byPerson.get(id)?.allowPublicEmail).toBe(true);

      // Change phone to SENTINEL_B -> phone drops to false, email stays true
      editContacts(doc, w, [['ctPeople', id, 'workPhone', SENTINEL_B]]);
      expect(projectContacts(doc).byPerson.get(id)?.allowPublicPhone).toBe(false);
      expect(projectContacts(doc).byPerson.get(id)?.allowPublicEmail).toBe(true);

      // Change phone back to SENTINEL_A (which was explicitly approved and never revoked)
      editContacts(doc, w, [['ctPeople', id, 'workPhone', SENTINEL_A]]);
      expect(projectContacts(doc).byPerson.get(id)?.allowPublicPhone).toBe(true);

      // Change to SENTINEL_B, explicitly approve SENTINEL_B, then change back to SENTINEL_A
      // Latest approval was for SENTINEL_B, so SENTINEL_A is NO LONGER approved!
      editContacts(doc, w, [['ctPeople', id, 'workPhone', SENTINEL_B]]);
      editContacts(doc, w, [
        ['ctPeople', id, 'allowPublicPhone', true],
        ['ctPeople', id, 'publicPhoneApproved', SENTINEL_B],
      ]);
      expect(projectContacts(doc).byPerson.get(id)?.allowPublicPhone).toBe(true);
      editContacts(doc, w, [['ctPeople', id, 'workPhone', SENTINEL_A]]);
      expect(projectContacts(doc).byPerson.get(id)?.allowPublicPhone).toBe(false);

      // Toggle permission OFF on email -> false even though MAIL_A is unchanged
      editContacts(doc, w, [['ctPeople', id, 'allowPublicEmail', false]]);
      expect(projectContacts(doc).byPerson.get(id)?.allowPublicEmail).toBe(false);

      // Change email to MAIL_B and back to MAIL_A while toggled OFF -> must stay false
      editContacts(doc, w, [['ctPeople', id, 'workEmail', MAIL_B]]);
      editContacts(doc, w, [['ctPeople', id, 'workEmail', MAIL_A]]);
      expect(projectContacts(doc).byPerson.get(id)?.allowPublicEmail).toBe(false);

      // Toggle permission ON for MAIL_A -> true, then edit to MAIL_B -> false
      editContacts(doc, w, [
        ['ctPeople', id, 'allowPublicEmail', true],
        ['ctPeople', id, 'publicEmailApproved', MAIL_A],
      ]);
      expect(projectContacts(doc).byPerson.get(id)?.allowPublicEmail).toBe(true);
      editContacts(doc, w, [['ctPeople', id, 'workEmail', MAIL_B]]);
      expect(projectContacts(doc).byPerson.get(id)?.allowPublicEmail).toBe(false);

      // Toggle phone OFF then ON for SENTINEL_A -> true, then edit to SENTINEL_C -> false
      editContacts(doc, w, [['ctPeople', id, 'allowPublicPhone', false]]);
      expect(projectContacts(doc).byPerson.get(id)?.allowPublicPhone).toBe(false);
      editContacts(doc, w, [
        ['ctPeople', id, 'allowPublicPhone', true],
        ['ctPeople', id, 'publicPhoneApproved', SENTINEL_A],
      ]);
      expect(projectContacts(doc).byPerson.get(id)?.allowPublicPhone).toBe(true);
      editContacts(doc, w, [['ctPeople', id, 'workPhone', SENTINEL_C]]);
      expect(projectContacts(doc).byPerson.get(id)?.allowPublicPhone).toBe(false);
    } finally {
      doc.destroy();
    }
  });

  test('merge, merge undo, archive restore, and project duplication preserve fail-closed public eligibility', () => {
    const doc = new Y.Doc();
    const w1 = replica('w1'), w2 = replica('w2');
    const mergeOrigin = Symbol('merge');
    const undo = new Y.UndoManager(
      [doc.getMap('ctPeople'), doc.getMap('ctPersonForwards')],
      { trackedOrigins: new Set([mergeOrigin]), captureTimeout: 0 },
    );
    try {
      const PUB_PHONE = '+1-555-PUB-MERGE-11';
      const PRIV_PHONE = '+1-555-PRIV-MERGE-22';
      const PUB_EMAIL = 'pub-merge@example.test';
      const PRIV_EMAIL = 'priv-merge@example.test';

      addContactRecord(doc, w1, 'ctPeople', {
        displayName: 'Sam Duplicate', workPhone: PUB_PHONE, workEmail: PUB_EMAIL,
        allowPublicPhone: true, allowPublicEmail: true,
      }, undefined, 'a');
      addContactRecord(doc, w1, 'ctPeople', {
        displayName: 'Sam Duplicate', workPhone: PRIV_PHONE, workEmail: PRIV_EMAIL,
        allowPublicPhone: false, allowPublicEmail: false,
      }, undefined, 'b');

      // b was created after a (higher t), so b's private phone/email win the merge
      const preview = previewContactMerge(projectContacts(doc), 'a', 'b')!;
      expect(preview.chosen.get('workPhone')).toBe(PRIV_PHONE);
      expect(preview.chosen.get('allowPublicPhone')).toBe(false);
      expect(preview.chosen.get('workEmail')).toBe(PRIV_EMAIL);
      expect(preview.chosen.get('allowPublicEmail')).toBe(false);

      mergeContacts(doc, w1, 'a', 'b', mergeOrigin);
      const merged = projectContacts(doc).byPerson.get('a')!;
      expect(merged.workPhone).toBe(PRIV_PHONE);
      expect(merged.workEmail).toBe(PRIV_EMAIL);
      expect(merged.allowPublicPhone).toBe(false);
      expect(merged.allowPublicEmail).toBe(false);

      // Project duplication of merged doc must keep both false
      const dupMerged = new Y.Doc();
      try {
        const map = new Map<string, string>();
        duplicateContacts(doc, dupMerged, (oldId, nextId) => {
          const existing = map.get(oldId);
          if (existing) return existing;
          const allocated = nextId ?? crypto.randomUUID();
          map.set(oldId, allocated);
          return allocated;
        });
        const dupPeople = projectContacts(dupMerged).people;
        expect(dupPeople).toHaveLength(1);
        expect(dupPeople[0].workPhone).toBe(PRIV_PHONE);
        expect(dupPeople[0].allowPublicPhone).toBe(false);
        expect(dupPeople[0].allowPublicEmail).toBe(false);
      } finally {
        dupMerged.destroy();
      }

      // Edit a's phone to a third unapproved sentinel while merged, then undo merge
      const UNAPPROVED_3 = '+1-555-UNAPPROVED-33';
      editContacts(doc, w2, [['ctPeople', 'a', 'workPhone', UNAPPROVED_3]]);
      undo.undo();

      const personA = projectContacts(doc).byPerson.get('a')!;
      const personB = projectContacts(doc).byPerson.get('b')!;
      expect(personA.workPhone).toBe(UNAPPROVED_3);
      expect(personA.allowPublicPhone).toBe(false);
      expect(personB.workPhone).toBe(PRIV_PHONE);
      expect(personB.allowPublicPhone).toBe(false);

      // Archive restore and duplication after undo must also keep unapproved values false
      const restored = new Y.Doc();
      const dupAfterUndo = new Y.Doc();
      try {
        restoreContactsArchive(restored, collectContacts(doc));
        expect(projectContacts(restored).byPerson.get('a')?.allowPublicPhone).toBe(false);
        expect(projectContacts(restored).byPerson.get('b')?.allowPublicPhone).toBe(false);

        const idMap = new Map<string, string>();
        duplicateContacts(restored, dupAfterUndo, (oldId, nextId) => {
          const existing = idMap.get(oldId);
          if (existing) return existing;
          const allocated = nextId ?? crypto.randomUUID();
          idMap.set(oldId, allocated);
          return allocated;
        });
        for (const p of projectContacts(dupAfterUndo).people) {
          if (p.workPhone === UNAPPROVED_3 || p.workPhone === PRIV_PHONE) {
            expect(p.allowPublicPhone).toBe(false);
          }
          if (p.workEmail === PRIV_EMAIL) {
            expect(p.allowPublicEmail).toBe(false);
          }
        }
      } finally {
        restored.destroy();
        dupAfterUndo.destroy();
      }
    } finally {
      undo.destroy();
      doc.destroy();
    }
  });

  test('concurrent offline peer edits and approvals never cross-approve an unseen value', () => {
    const base = new Y.Doc();
    try {
      const ORIG = '+1-555-ORIG-00';
      const PEER_A_PHONE = '+1-555-PEERA-11';
      const PEER_B_PHONE = '+1-555-PEERB-22';

      addContactRecord(base, replica('seed'), 'ctPeople', {
        displayName: 'Alex Concurrent',
        workPhone: ORIG,
        allowPublicPhone: false,
      }, undefined, 'p1');

      const peerA = cloneDoc(base);
      const peerB = cloneDoc(base);
      try {
        // Peer A edits to PEER_A_PHONE and approves PEER_A_PHONE at clock 5
        editContacts(peerA, replica('a-writer', 4), [
          ['ctPeople', 'p1', 'workPhone', PEER_A_PHONE],
          ['ctPeople', 'p1', 'allowPublicPhone', true],
          ['ctPeople', 'p1', 'publicPhoneApproved', PEER_A_PHONE],
        ]);
        // Peer B edits to PEER_B_PHONE WITHOUT approving at higher clock 10
        editContacts(peerB, replica('b-writer', 9), [
          ['ctPeople', 'p1', 'workPhone', PEER_B_PHONE],
        ]);

        const mergedAB = cloneDoc(peerA);
        const mergedBA = cloneDoc(peerB);
        try {
          Y.applyUpdate(mergedAB, Y.encodeStateAsUpdate(peerB));
          Y.applyUpdate(mergedBA, Y.encodeStateAsUpdate(peerA));
          expect(projectContacts(mergedAB).byPerson.get('p1')?.workPhone).toBe(PEER_B_PHONE);
          expect(projectContacts(mergedAB).byPerson.get('p1')?.allowPublicPhone).toBe(false);
          expect(projectContacts(mergedBA).byPerson.get('p1')?.workPhone).toBe(PEER_B_PHONE);
          expect(projectContacts(mergedBA).byPerson.get('p1')?.allowPublicPhone).toBe(false);
        } finally {
          mergedAB.destroy();
          mergedBA.destroy();
        }
      } finally {
        peerA.destroy();
        peerB.destroy();
      }
    } finally {
      base.destroy();
    }
  });

  test('public call sheet JSON, lines, and PDF never contain unapproved sentinel phone/email', async () => {
    const doc = new Y.Doc();
    const w = replica('cs-writer');
    try {
      const UNAPPROVED_PHONE = '+1-555-SECRET-998877';
      const UNAPPROVED_EMAIL = 'secret-998877@private.test';
      const APPROVED_PHONE = '+1-555-PUBLIC-112233';
      const APPROVED_EMAIL = 'public-112233@office.test';

      const schId = createSchedule(doc, w, 'Main Schedule', []);
      const dayId = createShootDay(doc, w, schId, 'Day 1', 'America/New_York', undefined, {
        date: '2026-07-10',
        generalCall: { minute: 420, dayOffset: 0, fold: null },
      });
      const day = projectSchedule(doc, new Map()).days.find(d => d.id === dayId)!;
      const sheetId = createCallSheet(doc, w, day);

      // Add an unapproved public contact card with sentinel private phone/email
      const unapprovedCard = addSheetRow(doc, w, sheetId, 'csPublicContacts', {
        label: 'Private Card',
        phone: UNAPPROVED_PHONE,
        email: UNAPPROVED_EMAIL,
        approved: false,
      });

      // Add a second public contact card that was approved for APPROVED values, then mutated to UNAPPROVED values
      const mutatedCard = addSheetRow(doc, w, sheetId, 'csPublicContacts', {
        label: 'Mutated Card',
        phone: APPROVED_PHONE,
        email: APPROVED_EMAIL,
      });
      const regs1 = projectCallSheets(doc).registers;
      editCallSheet(doc, w, [
        ['csPublicContacts', mutatedCard, 'approved', true],
        ['csPublicContacts', mutatedCard, 'approval', {
          label: 'Mutated Card',
          phone: APPROVED_PHONE,
          email: APPROVED_EMAIL,
          basis: publicContactBasis(regs1.get('csPublicContacts')!, mutatedCard),
        }],
      ]);
      // Mutate phone to unapproved sentinel after approval -> approval must invalidate!
      editCallSheet(doc, w, [['csPublicContacts', mutatedCard, 'phone', UNAPPROVED_PHONE]]);

      // Add a legitimately approved public contact card
      const validCard = addSheetRow(doc, w, sheetId, 'csPublicContacts', {
        label: 'Production Office',
        phone: APPROVED_PHONE,
        email: APPROVED_EMAIL,
      });
      const regs2 = projectCallSheets(doc).registers;
      editCallSheet(doc, w, [
        ['csPublicContacts', validCard, 'approved', true],
        ['csPublicContacts', validCard, 'approval', {
          label: 'Production Office',
          phone: APPROVED_PHONE,
          email: APPROVED_EMAIL,
          basis: publicContactBasis(regs2.get('csPublicContacts')!, validCard),
        }],
      ]);

      // Add a recipient with private phone/email (recipient phones/emails are never on public call sheets)
      addSheetRow(doc, w, sheetId, 'csRecipients', {
        displayName: 'Lead Actor',
        department: 'Cast',
        job: 'Lead',
        phone: UNAPPROVED_PHONE,
        email: UNAPPROVED_EMAIL,
      });

      const sheet = projectCallSheets(doc).sheets.find(s => s.id === sheetId)!;
      expect(sheet.publicContacts.find(c => c.id === unapprovedCard)?.approved).toBe(false);
      expect(sheet.publicContacts.find(c => c.id === mutatedCard)?.approved).toBe(false);
      expect(sheet.publicContacts.find(c => c.id === validCard)?.approved).toBe(true);

      const view = publicCallSheet(sheet, 1, null)!;
      const json = JSON.stringify(view);
      expect(json).not.toContain(UNAPPROVED_PHONE);
      expect(json).not.toContain(UNAPPROVED_EMAIL);
      expect(json).toContain(APPROVED_PHONE);
      expect(json).toContain(APPROVED_EMAIL);

      const lines = callSheetLines(view).join('\n');
      expect(lines).not.toContain(UNAPPROVED_PHONE);
      expect(lines).not.toContain(UNAPPROVED_EMAIL);
      expect(lines).toContain(APPROVED_PHONE);

      const fontsDir = join(dirname(createRequire(import.meta.url).resolve('@inkwell/shared/package.json')), 'fonts');
      const pdfBytes = await callSheetPdf(view, file => readFileSync(join(fontsDir, file)));
      const pdfText = extractPdfStrings(pdfBytes);
      expect(pdfText).not.toContain(UNAPPROVED_PHONE);
      expect(pdfText).not.toContain(UNAPPROVED_EMAIL);
    } finally {
      doc.destroy();
    }
  });

  test('fast-check: duplication + archive restore + toggle + merge + undo never mark an unapproved value public', () => {
    const phoneArb = fc.constantFrom('+1-555-0001', '+1-555-0002', '+1-555-0003', '');
    const emailArb = fc.constantFrom('a@test.example', 'b@test.example', 'c@test.example', '');
    const stepArb = fc.oneof(
      fc.record({ kind: fc.constant('editPhone' as const), peer: fc.constantFrom(0, 1), target: fc.constantFrom(0, 1), value: phoneArb }),
      fc.record({ kind: fc.constant('editEmail' as const), peer: fc.constantFrom(0, 1), target: fc.constantFrom(0, 1), value: emailArb }),
      fc.record({ kind: fc.constant('approvePhone' as const), peer: fc.constantFrom(0, 1), target: fc.constantFrom(0, 1) }),
      fc.record({ kind: fc.constant('approveEmail' as const), peer: fc.constantFrom(0, 1), target: fc.constantFrom(0, 1) }),
      fc.record({ kind: fc.constant('revokePhone' as const), peer: fc.constantFrom(0, 1), target: fc.constantFrom(0, 1) }),
      fc.record({ kind: fc.constant('revokeEmail' as const), peer: fc.constantFrom(0, 1), target: fc.constantFrom(0, 1) }),
      fc.record({ kind: fc.constant('merge' as const), peer: fc.constantFrom(0, 1) }),
      fc.record({ kind: fc.constant('undo' as const), peer: fc.constantFrom(0, 1) }),
      fc.record({ kind: fc.constant('sync' as const) }),
    );

    fc.assert(fc.property(fc.array(stepArb, { minLength: 1, maxLength: 18 }), steps => {
      const base = new Y.Doc();
      const seed = replica('seed');
      addContactRecord(base, seed, 'ctPeople', { displayName: 'One', workPhone: '+1-555-INIT1', workEmail: 'init1@test.example' }, undefined, 'p0');
      addContactRecord(base, seed, 'ctPeople', { displayName: 'Two', workPhone: '+1-555-INIT2', workEmail: 'init2@test.example' }, undefined, 'p1');
      const docs = [cloneDoc(base), cloneDoc(base)] as const;
      const reps = [replica('peer-0'), replica('peer-1')] as const;
      const origins = [Symbol('o0'), Symbol('o1')] as const;
      const undos = [
        new Y.UndoManager([docs[0].getMap('ctPeople'), docs[0].getMap('ctPersonForwards')], { trackedOrigins: new Set([origins[0]]), captureTimeout: 0 }),
        new Y.UndoManager([docs[1].getMap('ctPeople'), docs[1].getMap('ctPersonForwards')], { trackedOrigins: new Set([origins[1]]), captureTimeout: 0 }),
      ] as const;

      const everApprovedPhones = new Set<string>();
      const everApprovedEmails = new Set<string>();
      const ids = ['p0', 'p1'] as const;

      const assertValid = (d: Y.Doc) => {
        for (const p of projectContacts(d).people) {
          if (p.allowPublicPhone) expect(everApprovedPhones.has(p.workPhone)).toBe(true);
          if (p.allowPublicEmail) expect(everApprovedEmails.has(p.workEmail)).toBe(true);
        }
      };

      try {
        for (const step of steps) {
          if (step.kind === 'sync') {
            Y.applyUpdate(docs[0], Y.encodeStateAsUpdate(docs[1]));
            Y.applyUpdate(docs[1], Y.encodeStateAsUpdate(docs[0]));
          } else if (step.kind === 'undo') {
            undos[step.peer].undo();
          } else if (step.kind === 'merge') {
            const dir = projectContacts(docs[step.peer]);
            const r0 = dir.resolution.get('p0'), r1 = dir.resolution.get('p1');
            if (r0 && r1 && r0 !== r1) mergeContacts(docs[step.peer], reps[step.peer], r0, r1, origins[step.peer]);
          } else {
            const d = docs[step.peer];
            const dir = projectContacts(d);
            const resolved = dir.resolution.get(ids[step.target]);
            const person = resolved ? dir.byPerson.get(resolved) : undefined;
            if (!person) continue;
            if (step.kind === 'editPhone') editContacts(d, reps[step.peer], [['ctPeople', person.id, 'workPhone', step.value]], origins[step.peer]);
            if (step.kind === 'editEmail') editContacts(d, reps[step.peer], [['ctPeople', person.id, 'workEmail', step.value]], origins[step.peer]);
            if (step.kind === 'approvePhone') {
              everApprovedPhones.add(person.workPhone);
              editContacts(d, reps[step.peer], [
                ['ctPeople', person.id, 'allowPublicPhone', true],
                ['ctPeople', person.id, 'publicPhoneApproved', person.workPhone],
              ], origins[step.peer]);
            }
            if (step.kind === 'approveEmail') {
              everApprovedEmails.add(person.workEmail);
              editContacts(d, reps[step.peer], [
                ['ctPeople', person.id, 'allowPublicEmail', true],
                ['ctPeople', person.id, 'publicEmailApproved', person.workEmail],
              ], origins[step.peer]);
            }
            if (step.kind === 'revokePhone') editContacts(d, reps[step.peer], [['ctPeople', person.id, 'allowPublicPhone', false]], origins[step.peer]);
            if (step.kind === 'revokeEmail') editContacts(d, reps[step.peer], [['ctPeople', person.id, 'allowPublicEmail', false]], origins[step.peer]);
          }
          assertValid(docs[0]);
          assertValid(docs[1]);
        }

        Y.applyUpdate(docs[0], Y.encodeStateAsUpdate(docs[1]));
        assertValid(docs[0]);

        const restored = new Y.Doc();
        const dup = new Y.Doc();
        try {
          restoreContactsArchive(restored, collectContacts(docs[0]));
          assertValid(restored);
          const idMap = new Map<string, string>();
          duplicateContacts(restored, dup, (oldId, nextId) => {
            const existing = idMap.get(oldId);
            if (existing) return existing;
            const allocated = nextId ?? crypto.randomUUID();
            idMap.set(oldId, allocated);
            return allocated;
          });
          assertValid(dup);
        } finally {
          restored.destroy();
          dup.destroy();
        }
      } finally {
        undos[0].destroy();
        undos[1].destroy();
        docs[0].destroy();
        docs[1].destroy();
        base.destroy();
      }
    }), { numRuns: 100 });
  });
});

describe('qa6cc Fix 6: coupled ctCrew departmentId and placement resolution', () => {
  test('Keep current and Use alternative on live ctCrew departmentId resolve both departmentId and placement cleanly', () => {
    const base = new Y.Doc();
    try {
      const w = replica('seed');
      const person = addContactRecord(base, w, 'ctPeople', { displayName: 'Jordan' });
      const d1 = addContactRecord(base, w, 'ctDepartments', { name: 'Camera' });
      const d2 = addContactRecord(base, w, 'ctDepartments', { name: 'Sound' });
      const d3 = addContactRecord(base, w, 'ctDepartments', { name: 'Grip' });
      const crew = addContactRecord(base, w, 'ctCrew', {
        personId: person, departmentId: d1, job: 'Operator', startDate: null, endDate: null,
      });

      const peerA = cloneDoc(base);
      const peerB = cloneDoc(base);
      try {
        updateContactAssignment(peerA, replica('z-wins', 10), 'ctCrew', crew, { departmentId: d2 });
        updateContactAssignment(peerB, replica('a-loses', 10), 'ctCrew', crew, { departmentId: d3 });

        // Test Keep current (d2)
        const docKeep = cloneDoc(peerA);
        Y.applyUpdate(docKeep, Y.encodeStateAsUpdate(peerB));
        expect(projectContacts(docKeep).crew[0].warnings).toContain('Conflicting departmentId');
        expect(projectContacts(docKeep).crew[0].warnings).toContain('Conflicting placement');

        updateContactAssignment(docKeep, replica('resolver', 20), 'ctCrew', crew, { departmentId: d2 });
        const kept = projectContacts(docKeep).crew.find(r => r.id === crew)!;
        expect(kept.departmentId).toBe(d2);
        expect(kept.placement?.parentId).toBe(d2);
        expect(kept.warnings).not.toContain('Incomplete crew assignment');
        expect(kept.warnings).not.toContain('Conflicting departmentId');
        expect(kept.warnings).not.toContain('Conflicting placement');
        docKeep.destroy();

        // Test Use alternative (d3)
        const docUse = cloneDoc(peerA);
        Y.applyUpdate(docUse, Y.encodeStateAsUpdate(peerB));
        updateContactAssignment(docUse, replica('resolver', 20), 'ctCrew', crew, { departmentId: d3 });
        const used = projectContacts(docUse).crew.find(r => r.id === crew)!;
        expect(used.departmentId).toBe(d3);
        expect(used.placement?.parentId).toBe(d3);
        expect(used.warnings).not.toContain('Incomplete crew assignment');
        expect(used.warnings).not.toContain('Conflicting departmentId');
        expect(used.warnings).not.toContain('Conflicting placement');
        docUse.destroy();
      } finally {
        peerA.destroy();
        peerB.destroy();
      }
    } finally {
      base.destroy();
    }
  });

  test('Keep current and Use alternative on unavailable (removed) ctCrew departmentId leave assignment complete when restored', () => {
    const base = new Y.Doc();
    try {
      const w = replica('seed');
      const person = addContactRecord(base, w, 'ctPeople', { displayName: 'Riley' });
      const d1 = addContactRecord(base, w, 'ctDepartments', { name: 'Camera' });
      const d2 = addContactRecord(base, w, 'ctDepartments', { name: 'Sound' });
      const d3 = addContactRecord(base, w, 'ctDepartments', { name: 'Grip' });
      const crew = addContactRecord(base, w, 'ctCrew', {
        personId: person, departmentId: d1, job: 'Boom', startDate: null, endDate: null,
      });

      const peerA = cloneDoc(base);
      const peerB = cloneDoc(base);
      try {
        updateContactAssignment(peerA, replica('z-wins', 10), 'ctCrew', crew, { departmentId: d2 });
        editContacts(peerA, replica('z-wins', 11), [['ctCrew', crew, 'exists', false]]);
        updateContactAssignment(peerB, replica('a-loses', 10), 'ctCrew', crew, { departmentId: d3 });

        for (const chosen of [d2, d3]) {
          const merged = cloneDoc(peerA);
          try {
            Y.applyUpdate(merged, Y.encodeStateAsUpdate(peerB));
            expect(projectContacts(merged).hiddenConflicts.find(h => h.id === crew)).toBeDefined();

            updateContactAssignment(merged, replica('resolver', 25), 'ctCrew', crew, { departmentId: chosen });
            expect(projectContacts(merged).hiddenConflicts.find(h => h.id === crew)).toBeUndefined();

            const regs = readContactsRegisters(merged).maps.get('ctCrew')?.get(crew);
            expect(registerHasConflict(regs?.get('departmentId'))).toBe(false);
            expect(registerHasConflict(regs?.get('placement'))).toBe(false);

            editContacts(merged, replica('resolver', 26), [['ctCrew', crew, 'exists', true]]);
            const restored = projectContacts(merged).crew.find(r => r.id === crew)!;
            expect(restored.departmentId).toBe(chosen);
            expect(restored.placement?.parentId).toBe(chosen);
            expect(restored.warnings).not.toContain('Incomplete crew assignment');
          } finally {
            merged.destroy();
          }
        }
      } finally {
        peerA.destroy();
        peerB.destroy();
      }
    } finally {
      base.destroy();
    }
  });

  test('unavailable ctCrew with missing placement still gets valid placement when departmentId conflict is resolved', () => {
    const doc = new Y.Doc();
    try {
      const w = replica('seed');
      const person = addContactRecord(doc, w, 'ctPeople', { displayName: 'Pat' });
      const d1 = addContactRecord(doc, w, 'ctDepartments', { name: 'Art' });
      const d2 = addContactRecord(doc, w, 'ctDepartments', { name: 'Props' });
      const crew = 'crew-missing-placement';
      const map = doc.getMap('ctCrew');
      map.set(tupleKey([crew, 'exists', crypto.randomUUID()]), { v: false, t: 1, writer: 'w1', supersedes: [] });
      map.set(tupleKey([crew, 'personId', crypto.randomUUID()]), { v: person, t: 1, writer: 'w1', supersedes: [] });
      map.set(tupleKey([crew, 'job', crypto.randomUUID()]), { v: 'Buyer', t: 1, writer: 'w1', supersedes: [] });
      map.set(tupleKey([crew, 'departmentId', crypto.randomUUID()]), { v: d1, t: 2, writer: 'w1', supersedes: [] });
      map.set(tupleKey([crew, 'departmentId', crypto.randomUUID()]), { v: d2, t: 2, writer: 'w2', supersedes: [] });

      updateContactAssignment(doc, replica('res', 10), 'ctCrew', crew, { departmentId: d2 });
      editContacts(doc, replica('res', 11), [['ctCrew', crew, 'exists', true]]);
      const row = projectContacts(doc).crew.find(r => r.id === crew)!;
      expect(row.departmentId).toBe(d2);
      expect(row.placement?.parentId).toBe(d2);
      expect(row.warnings).not.toContain('Incomplete crew assignment');
    } finally {
      doc.destroy();
    }
  });
});
