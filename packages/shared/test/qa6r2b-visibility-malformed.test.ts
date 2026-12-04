import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { expect, test } from 'vitest';
import * as Y from 'yjs';
import { tupleKey, type Replica } from '@inkwell/shared/kernel';
import {
  addContactRecord, contactText, contactsCsv, contactsPdf, editContacts, mergeContacts,
  projectContacts, updateContactAssignment,
} from '@inkwell/shared/modules/contacts';
import {
  addSheetRow, callSheetCsv, callSheetPdf, createCallSheet, editCallSheet, projectCallSheets,
  publicCallSheet, publicContactBasis, sheetText,
} from '@inkwell/shared/modules/call-sheets';
import { createSchedule, createShootDay, projectSchedule } from '@inkwell/shared/modules/shooting-schedule';

const require = createRequire(import.meta.url);
const fontDir = join(dirname(require.resolve('@inkwell/shared/package.json')), 'fonts');
const loadFont = (file: string) => readFileSync(join(fontDir, file));

function seedProject(doc: Y.Doc, replica: Replica) {
  const schedule = createSchedule(doc, replica, 'QA6R2B Production', []);
  createShootDay(doc, replica, schedule, 'Stage A', 'America/Toronto', undefined, {
    date: '2026-11-29',
    generalCall: { minute: 420, dayOffset: 0, fold: null },
  });
  const day = projectSchedule(doc).days[0];
  const sheetId = createCallSheet(doc, replica, day);
  return { day, sheetId };
}

test('CT6 CT16: publicCallSheet enforces approval.basis against ABA edits on every public contact field and never leaks sentinels', () => {
  const doc = new Y.Doc();
  const writer: Replica = { writer: 'qa6r2b-basis', clock: 0 };
  try {
    const { sheetId } = seedProject(doc, writer);
    const person = addContactRecord(doc, writer, 'ctPeople', {
      displayName: 'Public Producer',
      workPhone: 'SENTINEL-APPROVED-PHONE',
      workEmail: 'SENTINEL-PRIVATE-EMAIL@example.test',
      company: 'SENTINEL-PRIVATE-COMPANY',
      allowPublicPhone: true,
      allowPublicEmail: false,
    });
    doc.getText(contactText(person)).insert(0, 'SENTINEL-PRODUCTION-NOTES');
    doc.getText(sheetText(sheetId, 'privateNotes')).insert(0, 'SENTINEL-SHEET-PRIVATE');
    const recipient = addSheetRow(doc, writer, sheetId, 'csRecipients', {
      contactId: person,
      displayName: 'Public Producer',
      phone: 'SENTINEL-RECIPIENT-PHONE',
      email: 'SENTINEL-RECIPIENT-EMAIL@example.test',
    });
    const otherRecipient = addSheetRow(doc, writer, sheetId, 'csRecipients', {
      displayName: 'Other Crew',
      phone: 'SENTINEL-OTHER-PHONE',
      email: 'SENTINEL-OTHER-EMAIL@example.test',
    });
    doc.getText(sheetText(otherRecipient, 'instructions')).insert(0, 'SENTINEL-OTHER-INSTRUCTIONS');

    const card = addSheetRow(doc, writer, sheetId, 'csPublicContacts', {
      contactId: person,
      label: 'Public Producer',
      phone: 'SENTINEL-APPROVED-PHONE',
      email: '',
    });

    const approve = () => {
      const sheet = projectCallSheets(doc).sheets.find(s => s.id === sheetId)!;
      const row = sheet.publicContacts.find(c => c.id === card)!;
      const basis = publicContactBasis(projectCallSheets(doc).registers.get('csPublicContacts')!, card);
      editCallSheet(doc, writer, [
        ['csPublicContacts', card, 'approved', true],
        ['csPublicContacts', card, 'approval', { label: row.label, phone: row.phone, email: row.email, basis }],
      ]);
    };

    const assertClean = (expectCard: boolean) => {
      const sheet = projectCallSheets(doc).sheets.find(s => s.id === sheetId)!;
      for (const recipientId of [null, recipient]) {
        const view = publicCallSheet(sheet, 1, recipientId)!;
        const serialized = JSON.stringify(view);
        expect(serialized).not.toMatch(/SENTINEL-PRIVATE-EMAIL|SENTINEL-PRIVATE-COMPANY|SENTINEL-PRODUCTION-NOTES|SENTINEL-SHEET-PRIVATE|SENTINEL-RECIPIENT-PHONE|SENTINEL-RECIPIENT-EMAIL|SENTINEL-OTHER-PHONE|SENTINEL-OTHER-EMAIL|SENTINEL-OTHER-INSTRUCTIONS/);
        expect(serialized).not.toContain(person);
        if (expectCard) {
          expect(view.contacts).toEqual([{ label: 'Public Producer', phone: 'SENTINEL-APPROVED-PHONE', email: '' }]);
        } else {
          expect(view.contacts).toEqual([]);
          expect(serialized).not.toContain('SENTINEL-APPROVED-PHONE');
        }
      }
    };

    // Unapproved by default
    assertClean(false);

    // Approved with valid basis
    approve();
    assertClean(true);

    // ABA edit on each of the 4 basis fields must invalidate prior approval
    for (const [field, temp, restored] of [
      ['phone', 'TEMP-PHONE', 'SENTINEL-APPROVED-PHONE'],
      ['label', 'TEMP-LABEL', 'Public Producer'],
      ['email', 'TEMP-EMAIL', ''],
      ['contactId', null, person],
    ] as const) {
      editCallSheet(doc, writer, [['csPublicContacts', card, field, temp]]);
      editCallSheet(doc, writer, [['csPublicContacts', card, field, restored]]);
      assertClean(false);
      approve();
      assertClean(true);
    }

    // Legacy approval without basis still honors logical timestamp and fails on newer field op
    const legacyOp = crypto.randomUUID();
    const nextT = ++writer.clock + 5;
    doc.getMap('csPublicContacts').set(tupleKey([card, 'approval', legacyOp]), {
      v: { label: 'Public Producer', phone: 'SENTINEL-APPROVED-PHONE', email: '' },
      t: nextT,
      writer: writer.writer,
    });
    writer.clock = nextT;
    assertClean(true);
    editCallSheet(doc, writer, [['csPublicContacts', card, 'phone', 'SENTINEL-APPROVED-PHONE']]);
    assertClean(false);
  } finally {
    doc.destroy();
  }
});

test('CT7: contactsCsv and contactsPdf default to names/roles and neutralize formula payloads across every column', async () => {
  const doc = new Y.Doc();
  const writer: Replica = { writer: 'qa6r2b-csv', clock: 0 };
  try {
    const dept = addContactRecord(doc, writer, 'ctDepartments', { name: '\t+DeptFormula' });
    const active = addContactRecord(doc, writer, 'ctPeople', {
      displayName: '  ＝NameFormula',
      workPhone: '+1-555-PRIVATE-PHONE',
      workEmail: '@private-mail.example.test',
      company: 'PRIVATE-CORP',
    });
    const archived = addContactRecord(doc, writer, 'ctPeople', {
      displayName: 'Archived Secret',
      workPhone: '+1-555-ARCHIVED',
      archived: true,
    });
    doc.getText(contactText(active)).insert(0, 'PRIVATE-DIRECTOR-NOTES');
    addContactRecord(doc, writer, 'ctCrew', { personId: active, departmentId: dept, job: '-JobFormula' });
    const directory = projectContacts(doc);

    const defaultCsv = contactsCsv(directory);
    expect(defaultCsv).toBe("Name,Assignments,Departments\r\n'  ＝NameFormula,'-JobFormula,'\t+DeptFormula\r\n");
    expect(defaultCsv).not.toMatch(/PRIVATE-PHONE|private-mail|PRIVATE-CORP|PRIVATE-DIRECTOR-NOTES|Archived Secret/);

    const optInCsv = contactsCsv(directory, { phone: true, email: true, archived: true });
    expect(optInCsv).toContain("'+1-555-PRIVATE-PHONE");
    expect(optInCsv).toContain("'@private-mail.example.test");
    expect(optInCsv).toContain('Archived Secret');
    expect(optInCsv).not.toMatch(/PRIVATE-CORP|PRIVATE-DIRECTOR-NOTES/);

    const pdfBytes = await contactsPdf(directory, loadFont);
    expect(Buffer.from(pdfBytes).subarray(0, 5).toString()).toBe('%PDF-');
    expect(archived).toBeTruthy();
  } finally {
    doc.destroy();
  }
});

test('CT10: malformed approval bases, malformed supersedes conflict records, and hostile Yjs values never crash projections or exports', async () => {
  const doc = new Y.Doc();
  const writer: Replica = { writer: 'qa6r2b-malformed', clock: 0 };
  try {
    const { sheetId } = seedProject(doc, writer);
    const p1 = addContactRecord(doc, writer, 'ctPeople', {
      displayName: 'Safe Person',
      workPhone: 'SAFE-PHONE',
      workEmail: 'safe@example.test',
      allowPublicPhone: true,
    });
    const p2 = addContactRecord(doc, writer, 'ctPeople', { displayName: 'Second Person' });
    const dept = addContactRecord(doc, writer, 'ctDepartments', { name: 'Camera' });
    const crew = addContactRecord(doc, writer, 'ctCrew', { personId: p1, departmentId: dept, job: 'DP' });
    const card = addSheetRow(doc, writer, sheetId, 'csPublicContacts', {
      contactId: p1,
      label: 'Safe Person',
      phone: 'SHOULD-NOT-LEAK-ON-BAD-BASIS',
      email: '',
    });

    // Inject valid approved=true alongside every malformed approval.basis variant
    editCallSheet(doc, writer, [['csPublicContacts', card, 'approved', true]]);
    const badApprovals: unknown[] = [
      { label: 'Safe Person', phone: 'SHOULD-NOT-LEAK-ON-BAD-BASIS', email: '', basis: 'not-an-array' },
      { label: 'Safe Person', phone: 'SHOULD-NOT-LEAK-ON-BAD-BASIS', email: '', basis: [] },
      { label: 'Safe Person', phone: 'SHOULD-NOT-LEAK-ON-BAD-BASIS', email: '', basis: [null, null, null] },
      { label: 'Safe Person', phone: 'SHOULD-NOT-LEAK-ON-BAD-BASIS', email: '', basis: [null, null, null, null, null] },
      { label: 'Safe Person', phone: 'SHOULD-NOT-LEAK-ON-BAD-BASIS', email: '', basis: ['not-a-uuid', null, null, null] },
      { label: 'Safe Person', phone: 'SHOULD-NOT-LEAK-ON-BAD-BASIS', email: '', basis: [123, {}, [], true] },
      { label: 'Safe Person', phone: 'SHOULD-NOT-LEAK-ON-BAD-BASIS', email: '', basis: [null, null, null, null], extra: 1 },
      ['array-instead-of-object'],
      42,
      Object.assign(Object.create(null), { label: 'x', phone: 'y', email: 'z', basis: ['__proto__', null, null, null] }),
    ];
    for (const [i, value] of badApprovals.entries()) {
      doc.getMap('csPublicContacts').set(tupleKey([card, 'approval', crypto.randomUUID()]), {
        v: value, t: 100 + i, writer: 'hostile',
      });
    }

    // Inject malformed supersedes / conflict records across Contacts and Call Sheets maps
    const badSupersedes: unknown[] = [
      'not-an-array',
      [123],
      [null],
      ['not-a-uuid'],
      ['__proto__', 'constructor'],
      { nested: [] },
    ];
    for (const [i, supersedes] of badSupersedes.entries()) {
      doc.getMap('ctPeople').set(tupleKey([p1, 'displayName', crypto.randomUUID()]), {
        v: 'Corrupt Name', t: 200 + i, writer: 'hostile', supersedes,
      });
      doc.getMap('ctDepartments').set(tupleKey([dept, 'name', crypto.randomUUID()]), {
        v: 'Corrupt Dept', t: 200 + i, writer: 'hostile', supersedes,
      });
      doc.getMap('ctCrew').set(tupleKey([crew, 'job', crypto.randomUUID()]), {
        v: 'Corrupt Job', t: 200 + i, writer: 'hostile', supersedes,
      });
      doc.getMap('csSheets').set(tupleKey([sheetId, 'title', crypto.randomUUID()]), {
        v: 'Corrupt Title', t: 200 + i, writer: 'hostile', supersedes,
      });
    }

    // Self-superseding and mutually cyclic valid UUID supersedes
    const cycA = crypto.randomUUID(), cycB = crypto.randomUUID(), cycSelf = crypto.randomUUID();
    doc.getMap('ctPeople').set(tupleKey([p1, 'company', cycSelf]), {
      v: 'SelfCycle', t: 300, writer: 'w1', supersedes: [cycSelf],
    });
    doc.getMap('ctPeople').set(tupleKey([p1, 'workPhone', cycA]), {
      v: 'CycleA', t: 301, writer: 'w1', supersedes: [cycB, cycB],
    });
    doc.getMap('ctPeople').set(tupleKey([p1, 'workPhone', cycB]), {
      v: 'CycleB', t: 302, writer: 'w2', supersedes: [cycA, crypto.randomUUID()],
    });

    // Cyclic & malformed person forwards + bad characters + embedded notes
    doc.getMap('ctPersonForwards').set(tupleKey([p1, p1, crypto.randomUUID()]), { v: true, t: 1, writer: 'w1' });
    doc.getMap('ctPersonForwards').set(tupleKey([p1, p2, crypto.randomUUID()]), { v: false, t: 2, writer: 'w1' });
    doc.getMap('ctPersonForwards').set(tupleKey([p2, p1, crypto.randomUUID()]), { v: 'yes', t: 3, writer: 'w1' });
    doc.getMap('characters').set('__proto__', { id: 'bad', name: 123 });
    doc.getText(contactText(p1)).insertEmbed(0, { hostile: true });

    const directory = projectContacts(doc);
    expect(directory.invalid).toBeGreaterThan(0);
    expect(directory.byPerson.get(p1)?.displayName).toBe('Safe Person');
    expect(directory.byPerson.get(p1)?.warnings).toContain('Invalid production notes');

    const sheets = projectCallSheets(doc);
    expect(sheets.invalid).toBeGreaterThan(0);
    const sheet = sheets.sheets.find(s => s.id === sheetId)!;
    // Malformed approval bases must fail closed
    expect(sheet.publicContacts[0].approved).toBe(false);
    const pub = publicCallSheet(sheet, 1, null)!;
    expect(pub.contacts).toEqual([]);
    expect(JSON.stringify(pub)).not.toContain('SHOULD-NOT-LEAK-ON-BAD-BASIS');

    // Presentation exports must not throw
    expect(contactsCsv(directory)).toContain('Safe Person');
    expect(Buffer.from(await contactsPdf(directory, loadFont)).subarray(0, 5).toString()).toBe('%PDF-');
    expect(callSheetCsv(sheet, 'recipients')).toContain('Name');
    expect(Buffer.from(await callSheetPdf(pub, loadFont)).subarray(0, 5).toString()).toBe('%PDF-');
  } finally {
    doc.destroy();
  }
});

test('CT3: concurrent offline edits across merged aliases and assignments converge identically in both delivery orders', () => {
  const base = new Y.Doc();
  const seed: Replica = { writer: 'seed', clock: 0 };
  const docA = new Y.Doc(), docB = new Y.Doc();
  const rA: Replica = { writer: 'coord-a', clock: 10 };
  const rB: Replica = { writer: 'coord-b', clock: 10 };
  try {
    const p1 = addContactRecord(base, seed, 'ctPeople', { displayName: 'Jordan', workPhone: '111' });
    const p2 = addContactRecord(base, seed, 'ctPeople', { displayName: 'Jordan', workPhone: '222' });
    const dept = addContactRecord(base, seed, 'ctDepartments', { name: 'Grip' });
    const crew = addContactRecord(base, seed, 'ctCrew', { personId: p1, departmentId: dept, job: 'Grip' });
    const initial = Y.encodeStateAsUpdate(base);
    Y.applyUpdate(docA, initial);
    Y.applyUpdate(docB, initial);
    const sv = Y.encodeStateVector(base);

    // Offline coordinator A merges p1 & p2 and edits crew job + notes
    mergeContacts(docA, rA, p1, p2);
    updateContactAssignment(docA, rA, 'ctCrew', crew, { job: 'Key Grip' });
    docA.getText(contactText(p1)).insert(0, 'NoteA ');

    // Online coordinator B concurrently edits p2's phone and crew job + notes
    editContacts(docB, rB, [['ctPeople', p2, 'workPhone', '333']]);
    updateContactAssignment(docB, rB, 'ctCrew', crew, { job: 'Best Boy Grip' });
    docB.getText(contactText(p1)).insert(0, 'NoteB ');

    const upA = Y.encodeStateAsUpdate(docA, sv);
    const upB = Y.encodeStateAsUpdate(docB, sv);
    const ab = new Y.Doc(), ba = new Y.Doc();
    try {
      Y.applyUpdate(ab, initial); Y.applyUpdate(ab, upA); Y.applyUpdate(ab, upB);
      Y.applyUpdate(ba, initial); Y.applyUpdate(ba, upB); Y.applyUpdate(ba, upA);

      const projAB = projectContacts(ab), projBA = projectContacts(ba);
      expect(projAB.people.map(p => ({ id: p.id, workPhone: p.workPhone, warnings: p.warnings, notes: p.notes })))
        .toEqual(projBA.people.map(p => ({ id: p.id, workPhone: p.workPhone, warnings: p.warnings, notes: p.notes })));
      expect(projAB.people).toHaveLength(1);
      expect(projAB.crew[0].warnings).toContain('Conflicting job');
      expect(projAB.people[0].notes.map(n => n.text).join('')).toContain('NoteA');
      expect(projAB.people[0].notes.map(n => n.text).join('')).toContain('NoteB');

      // Resolving the conflict on the merged survivor clears warnings on both replicas
      const survivor = projAB.people[0].id;
      editContacts(ab, rA, [['ctPeople', survivor, 'workPhone', '444']]);
      updateContactAssignment(ab, rA, 'ctCrew', crew, { job: projAB.crew[0].job });
      Y.applyUpdate(ba, Y.encodeStateAsUpdate(ab, Y.encodeStateVector(ba)));
      expect(projectContacts(ab).byPerson.get(survivor)?.warnings).not.toContain('Conflicting workPhone');
      expect(projectContacts(ba).byPerson.get(survivor)?.warnings).not.toContain('Conflicting workPhone');
      expect(projectContacts(ab).crew[0].warnings).not.toContain('Conflicting job');
      expect(projectContacts(ba).crew[0].warnings).not.toContain('Conflicting job');
    } finally {
      ab.destroy(); ba.destroy();
    }
  } finally {
    base.destroy(); docA.destroy(); docB.destroy();
  }
});
