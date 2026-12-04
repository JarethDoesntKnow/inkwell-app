import fc from 'fast-check';
import { expect, test } from 'vitest';
import * as Y from 'yjs';
import { addSheetRow, createCallSheet, editCallSheet, projectCallSheets, publicCallSheet } from '@inkwell/shared/modules/call-sheets';
import { createSchedule, createShootDay, editSchedule, projectSchedule } from '@inkwell/shared/modules/shooting-schedule';
import { applyOfflineReplay, canonicalJson, extractOfflineReplay, registerHeads, tupleKey } from '@inkwell/shared/kernel';
import {
  addContactRecord, collectContacts, contactsCsv, contactsRestoreScope, contactText, duplicateContacts, editContacts, mergeContacts,
  parseContactsArchive, previewContactMerge, projectContacts, restoreContactsArchive,
} from '@inkwell/shared/modules/contacts';

const settings = {
  numRuns: Number(process.env.FUZZ_RUNS ?? 150),
  ...(process.env.FUZZ_SEED ? { seed: Number(process.env.FUZZ_SEED) } : {}),
};
const replica = (writer: string) => ({ writer, clock: 0 });
const name = fc.fullUnicodeString({ minLength: 1, maxLength: 40 });
const identities = fc.shuffledSubarray(['constructor', '__proto__', 'a|b', 'a%b', 'x\u0000y', '\u5b57'], { minLength: 3, maxLength: 3 });
const clone = (doc: Y.Doc) => {
  const result = new Y.Doc();
  Y.applyUpdate(result, Y.encodeStateAsUpdate(doc));
  return result;
};
const deliver = (target: Y.Doc, ...sources: Y.Doc[]) => {
  for (const source of sources) Y.applyUpdate(target, Y.encodeStateAsUpdate(source));
};
const semantic = (doc: Y.Doc) => {
  const { people, tombstones, casting, crew } = projectContacts(doc);
  return canonicalJson({
    people: people.map(person => ({ ...person, fields: Object.fromEntries(person.fields), warnings: [...person.warnings].sort() })),
    tombstones,
    casting: casting.map(({ fields: _, ...row }) => row),
    crew: crew.map(({ fields: _, ...row }) => row),
  });
};

test('disconnected edits, cycles, tombstones and local undo converge without deriving identity from names', () => {
  fc.assert(fc.property(identities, name, name, name, fc.boolean(), ([a, b, c], sharedName, left, right, deleted) => {
    const base = new Y.Doc(), writer = replica('base');
    for (const id of [a, b, c]) addContactRecord(base, writer, 'ctPeople', { displayName: sharedName }, undefined, id);
    expect(projectContacts(base).people).toHaveLength(3);
    const x = clone(base), y = clone(base), z = clone(base);
    const own = replica('left'), peer = replica('right'), third = replica('third'), gesture = Symbol();
    const undo = new Y.UndoManager(x.getMap('ctPersonForwards'), { trackedOrigins: new Set([gesture]), captureTimeout: 0 });
    editContacts(x, own, [['ctPeople', a, 'company', left], ['ctPeople', a, 'workPhone', '+001']]);
    editContacts(y, peer, [['ctPeople', a, 'company', right], ['ctPeople', a, 'workEmail', 'copy@example.test']]);
    mergeContacts(x, own, a, b, gesture);
    mergeContacts(y, peer, b, c);
    mergeContacts(z, third, c, a);
    const cast = addContactRecord(y, peer, 'ctCasting', { personId: b, characterId: '__proto__',
      kind: 'double', startDate: null, endDate: '2026-11-29' });
    const departmentId = addContactRecord(x, own, 'ctDepartments', { name: 'Sound' });
    const crew = addContactRecord(x, own, 'ctCrew', { personId: c, departmentId, job: 'Mixer', startDate: null, endDate: null });
    if (deleted) editContacts(z, third, [['ctPeople', a, 'exists', false]]);
    const first = clone(base), last = clone(base);
    const observed = [base, x, y, z, first, last];
    try {
      deliver(first, x, y, z);
      deliver(last, z, y, x);
      expect(semantic(first)).toBe(semantic(last));
      const directory = projectContacts(first);
      if (deleted) {
        expect(directory.people).toHaveLength(0);
        expect(directory.tombstones).toHaveLength(1);
        expect(directory.casting[0]).toMatchObject({ id: cast, warnings: ['Missing person', 'Missing character'] });
        expect(directory.crew[0].id).toBe(crew);
        undo.undo();
        deliver(first, x);
        deliver(last, x);
        expect(first.getMap('ctPersonForwards').size).toBe(2);
        expect(semantic(first)).toBe(semantic(last));
        editContacts(first, own, [['ctPeople', a, 'exists', true]]);
        deliver(last, first);
        expect(semantic(first)).toBe(semantic(last));
        const restored = projectContacts(first);
        expect(restored.people).toHaveLength(1);
        expect(restored.people[0]).toMatchObject({ workPhone: '+001', workEmail: 'copy@example.test' });
        expect(restored.people[0].fields.get('company')).toHaveLength(2);
      } else {
        expect(directory.people).toHaveLength(1);
        expect(directory.people[0]).toMatchObject({ workPhone: '+001', workEmail: 'copy@example.test' });
        expect(directory.people[0].fields.get('company')).toHaveLength(2);
        expect(directory.casting[0]).toMatchObject({ id: cast, warnings: ['Missing character'] });
        expect(directory.crew[0].id).toBe(crew);
        undo.undo();
        deliver(first, x);
        deliver(last, x);
        expect(first.getMap('ctPersonForwards').size).toBe(2);
        expect(semantic(first)).toBe(semantic(last));
      }
    } finally { undo.destroy(); observed.forEach(doc => doc.destroy()); }
  }), settings);
});

test('malformed operations and legacy data remain readable and valid intervals warn on overlap', () => {
  fc.assert(fc.property(fc.anything(), name, fc.integer({ min: 1, max: 27 }), (invalid, personName, start) => {
    const doc = new Y.Doc(), writer = replica('fixture');
    try {
      doc.getMap('characters').set('hostile', invalid);
      doc.getMap('ctCasting').set(tupleKey(['__proto__', 'kind', crypto.randomUUID()]), { v: invalid, t: -1, writer: 'hostile' });
      doc.getMap('characters').set('legacy-name-key', { id: 'stable', name: 'Rob', actor: 'Legacy actor' });
      const personId = addContactRecord(doc, writer, 'ctPeople', { displayName: personName });
      const end = '2026-11-' + String(start + 1).padStart(2, '0');
      for (const kind of ['double', 'principal']) addContactRecord(doc, writer, 'ctCasting',
        { personId, characterId: 'stable', kind, startDate: end, endDate: end });
      const result = projectContacts(doc);
      expect(result.invalid).toBe(1);
      expect(result.characters.get('stable')?.actor).toBe('Legacy actor');
      expect(result.casting.every(row => row.warnings.join('') === 'Overlapping cast assignments')).toBe(true);
    } finally { doc.destroy(); }
  }), settings);
});

test('archive and duplication preserve private notes, tombstones, aliases and orphan references', () => {
  fc.assert(fc.property(identities, name, fc.constantFrom('=', '@', '+', '-', '\t', '\r'), ([a, b, orphan], suffix, formula) => {
    const source = new Y.Doc(), target = new Y.Doc(), restored = new Y.Doc(), writer = replica('fixture');
    try {
      addContactRecord(source, writer, 'ctPeople', { displayName: formula + suffix, workEmail: 'PRIVATE-MAIL' }, undefined, a);
      addContactRecord(source, writer, 'ctPeople', { displayName: formula + suffix }, undefined, b);
      const removed = addContactRecord(source, writer, 'ctPeople', { displayName: 'Removed person' });
      source.getText(contactText(b)).insert(0, 'PRIVATE-NOTES');
      mergeContacts(source, writer, a, b);
      editContacts(source, writer, [['ctPeople', removed, 'exists', false]]);
      addContactRecord(source, writer, 'ctCasting', { personId: b, characterId: orphan, kind: 'voice', startDate: null, endDate: null });
      const archive = collectContacts(source);
      const csv = contactsCsv(projectContacts(source));
      expect(csv).toContain("'" + formula);
      expect(csv).not.toMatch(/PRIVATE-MAIL|PRIVATE-NOTES|Work email/);
      expect(contactsCsv(projectContacts(source), { email: true })).toContain('PRIVATE-MAIL');
      restoreContactsArchive(restored, JSON.parse(JSON.stringify(archive)));
      expect(semantic(restored)).toBe(semantic(source));
      expect(() => parseContactsArchive({ ...archive, rows: [...archive.rows, archive.rows[0]] })).toThrow();
      const ids = new Map<string, string>();
      duplicateContacts(source, target, (id, generated) => {
        if (!ids.has(id)) ids.set(id, generated ?? crypto.randomUUID());
        return ids.get(id)!;
      }, () => 'mapped-orphan');
      const copy = projectContacts(target);
      const survivor = [a, b].sort()[0] === a ? a : b;
      expect(copy.people[0].id).toBe(ids.get(survivor));
      expect(copy.people[0].notes[0].text).toBe('PRIVATE-NOTES');
      expect(copy.tombstones).toHaveLength(1);
      expect(copy.tombstones[0].id).toBe(ids.get(removed));
      expect(copy.casting[0]).toMatchObject({ personId: ids.get(survivor), storedPersonId: ids.get(b), characterId: 'mapped-orphan' });
      restoreContactsArchive(restored, { version: 1, rows: [], texts: [] });
      expect(projectContacts(restored).people).toHaveLength(0);
    } finally { source.destroy(); target.destroy(); restored.destroy(); }
  }), settings);
});

test('selective recipient refresh preserves independent overrides and public output stays allowlisted', () => {
  fc.assert(fc.property(name, name, fc.integer({ min: 0, max: 1439 }), (previous, current, minute) => {
    const doc = new Y.Doc(), writer = replica('production');
    try {
      const person = addContactRecord(doc, writer, 'ctPeople', { displayName: 'Crew', workPhone: previous, workEmail: 'PRIVATE-DIRECTORY' });
      doc.getText(contactText(person)).insert(0, 'PRIVATE-NOTES');
      const board = createSchedule(doc, writer, 'Board', []);
      createShootDay(doc, writer, board, 'Stage', 'America/Toronto');
      const day = projectSchedule(doc).days[0];
      const sheet = createCallSheet(doc, writer, day);
      const call = { minute, dayOffset: 0, fold: null };
      const row = addSheetRow(doc, writer, sheet, 'csRecipients', { contactId: person, displayName: 'Crew', phone: previous, call });
      const captured = projectCallSheets(doc).sheets[0];
      editContacts(doc, writer, [['ctPeople', person, 'workPhone', current]]);
      expect(projectCallSheets(doc).sheets[0]).toEqual(captured);
      const accepted = projectContacts(doc).byPerson.get(person)!.workPhone;
      editCallSheet(doc, writer, [['csRecipients', row, 'phone', accepted]]);
      const draft = projectCallSheets(doc).sheets[0];
      expect(draft.recipients[0]).toMatchObject({ id: row, contactId: person, phone: current, call, email: '' });
      expect(captured.recipients[0].phone).toBe(previous);
      expect(JSON.stringify(publicCallSheet(draft, 1, row))).not.toMatch(/PRIVATE-(DIRECTORY|NOTES)|contactId|workPhone/);
    } finally { doc.destroy(); }
  }), settings);
});

test('the Contacts restore fence drops offline contact fields and notes and keeps unrelated schedule changes', () => {
  fc.assert(fc.property(name, name, (offline, dayLabel) => {
    const doc = new Y.Doc(), writer = replica('production');
    const id = addContactRecord(doc, writer, 'ctPeople', { displayName: 'Restored Contact' });
    const note = contactText(id);
    doc.getText(note).insert(0, 'Restored notes');
    const schedule = createSchedule(doc, writer, 'Board', []);
    const day = createShootDay(doc, writer, schedule, 'Stage', 'America/Toronto');
    const peer = clone(doc), peerWriter = replica('offline');
    try {
      const archive = collectContacts(doc);
      const vector = Y.encodeStateVector(doc);
      editContacts(peer, peerWriter, [['ctPeople', id, 'displayName', offline]]);
      peer.getText(note).insert(0, offline);
      editSchedule(peer, peerWriter, [['scDays', day, 'label', dayLabel]]);
      const dirty = {
        maps: {
          ctPeople: [...peer.getMap('ctPeople').keys()].filter(key => !doc.getMap('ctPeople').has(key)),
          scDays: [...peer.getMap('scDays').keys()].filter(key => !doc.getMap('scDays').has(key)),
        },
        texts: [note],
      };
      const pending = extractOfflineReplay(peer, dirty, [contactsRestoreScope], vector);
      expect(pending.dropped).toBe(true);
      restoreContactsArchive(doc, archive);
      applyOfflineReplay(doc, pending.replay);
      expect(projectContacts(doc).people[0]).toMatchObject({
        displayName: 'Restored Contact', notes: [{ id, text: 'Restored notes', invalid: false }],
      });
      expect(projectSchedule(doc).days[0].label).toBe(dayLabel);
    } finally { peer.destroy(); doc.destroy(); }
  }), settings);
});

test('merged person writes supersede observed alias values and retain unseen edits and history', () => {
  fc.assert(fc.property(identities, fc.constantFrom('displayName', 'company', 'workPhone', 'workEmail'),
    name, fc.boolean(), ([a, b, c], field, text, reverse) => {
      const doc = new Y.Doc(), writer = replica('coordinator');
      const peer = new Y.Doc();
      const origin = Symbol('edit merged person');
      const undo = new Y.UndoManager(doc.getMap('ctPeople'), { trackedOrigins: new Set([origin]) });
      try {
        [a, b, c].forEach((id, index) => addContactRecord(doc, writer, 'ctPeople',
          { displayName: 'Crew', [field]: text + index }, undefined, id));
        mergeContacts(doc, writer, a, b);
        mergeContacts(doc, writer, b, c);
        const before = projectContacts(doc).people[0];
        expect(before.warnings).toContain('Conflicting ' + field);
        deliver(peer, doc);
        editContacts(peer, replica('peer'), [['ctPeople', c, field, text + ' peer']]);
        editContacts(doc, writer, [['ctPeople', reverse ? a : before.id, field, text + ' resolved']], origin);
        const read = (target = doc) => projectContacts(target).people[0].fields.get(field)!;
        expect(registerHeads(read()).map(op => op.v)).toEqual([text + ' resolved']);
        expect(read()).toHaveLength(4);
        if (reverse) deliver(doc, peer);
        deliver(peer, doc);
        deliver(doc, peer);
        expect(registerHeads(read()).map(op => op.v).sort()).toEqual([text + ' peer', text + ' resolved']);
        expect(read(peer)).toEqual(read());
        undo.undo();
        expect(registerHeads(read()).map(op => op.v)).toEqual([text + ' peer']);
      } finally { undo.destroy(); peer.destroy(); doc.destroy(); }
    }), settings);
});

test('every Contacts register flags distinct concurrent heads in either delivery order', () => {
  fc.assert(fc.property(name, fc.boolean(), fc.boolean(), (text, same, reverse) => {
    const doc = new Y.Doc(), writer = replica('seed');
    const left = new Y.Doc(), right = new Y.Doc(), first = new Y.Doc(), last = new Y.Doc();
    try {
      addContactRecord(doc, writer, 'ctPeople', { displayName: 'Crew' }, undefined, 'person');
      addContactRecord(doc, writer, 'ctDepartments', { name: 'Sound' }, undefined, 'department');
      addContactRecord(doc, writer, 'ctCrew', { personId: 'person', departmentId: 'department', job: 'Mixer' }, undefined, 'crew');
      addContactRecord(doc, writer, 'ctCasting', { personId: 'person', characterId: 'character', kind: 'double' }, undefined, 'cast');
      const records = [
        ['ctPeople', 'person', { displayName: [text, text + 'B'], company: [text, text + 'B'],
          workPhone: [text, text + 'B'], workEmail: [text, text + 'B'], archived: [true, false],
          allowPublicPhone: [true, false], allowPublicEmail: [true, false], exists: [true, false] }],
        ['ctDepartments', 'department', { name: [text, text + 'B'], exists: [true, false] }],
        ['ctCrew', 'crew', { personId: ['person', 'other'], departmentId: ['department', 'other'],
          job: [text, text + 'B'], startDate: ['2026-11-01', null], endDate: [null, '2026-11-30'], exists: [true, false] }],
        ['ctCasting', 'cast', { personId: ['person', 'other'], characterId: ['character', 'other'],
          kind: ['double', 'principal'], startDate: ['2026-11-01', null], endDate: [null, '2026-11-30'], exists: [true, false] }],
      ] as const;
      addContactRecord(doc, writer, 'ctDepartments', { name: 'Art' }, undefined, 'other');
      const { byDepartment, crew } = projectContacts(doc);
      const departmentRanks = ['department', 'other'].map(id => byDepartment.get(id)!.placement!.rank);
      for (const target of [left, right, first, last]) deliver(target, doc);
      for (const [index, target] of [left, right].entries()) {
        const pick = same ? 0 : index;
        editContacts(target, replica(index ? 'right' : 'left'), records.flatMap(([map, id, fields]) =>
          Object.entries(fields).map(([field, values]) => [map, id, field, values[pick]] as const)
        ));
        editContacts(target, replica(index ? 'right' : 'left'), [
          ['ctDepartments', 'department', 'placement', { parentId: null, rank: departmentRanks[pick] }],
          ['ctCrew', 'crew', 'placement', { ...crew[0].placement!, parentId: pick ? 'other' : 'department' }],
        ]);
      }
      deliver(first, ...(reverse ? [right, left] : [left, right]));
      deliver(last, ...(reverse ? [left, right] : [right, left]));
      for (const target of [first, last]) {
        const directory = projectContacts(target);
        const visible = [...directory.people, ...directory.departments, ...directory.crew, ...directory.casting];
        for (const [, id, fields] of records) {
          const row = [...visible, ...directory.hiddenConflicts].find(row => row.id === id)!;
          const names = Object.keys(fields);
          if (id === 'department' || id === 'crew') names.push('placement');
          const warnings = row.warnings.filter(warning => warning.startsWith('Conflicting '));
          expect(warnings).toEqual(same ? [] : names.sort().map(field => 'Conflicting ' + field));
        }
      }
    } finally { [doc, left, right, first, last].forEach(target => target.destroy()); }
  }), settings);
});

test('merged-class liveness and archive apply to the whole class across any alias and delivery order', () => {
  fc.assert(fc.property(
    identities,
    fc.integer({ min: 0, max: 2 }),
    fc.integer({ min: 0, max: 2 }),
    fc.boolean(),
    fc.boolean(),
    ([a, b, c], tombstoneIndex, archiveIndex, restoreAfter, reverseDelivery) => {
      const base = new Y.Doc(), seed = replica('seed');
      const left = new Y.Doc(), right = new Y.Doc(), first = new Y.Doc(), last = new Y.Doc();
      try {
        const aliases = [a, b, c];
        for (const id of aliases) addContactRecord(base, seed, 'ctPeople', { displayName: 'Person ' + id }, undefined, id);
        mergeContacts(base, seed, a, b);
        mergeContacts(base, seed, b, c);
        deliver(left, base);
        deliver(right, base);

        // Archiving on any alias archives the merged person
        editContacts(left, replica('archiver'), [['ctPeople', aliases[archiveIndex], 'archived', true]]);
        expect(projectContacts(left).people).toHaveLength(1);
        expect(projectContacts(left).people[0].archived).toBe(true);

        // Tombstoning on any alias tombstones the entire merged class (never resurrecting under another alias)
        editContacts(right, replica('remover'), [['ctPeople', aliases[tombstoneIndex], 'exists', false]]);
        const removedView = projectContacts(right);
        expect(removedView.people).toHaveLength(0);
        expect(removedView.tombstones).toHaveLength(1);
        for (const id of aliases) expect(removedView.resolution.has(id)).toBe(false);

        deliver(first, ...(reverseDelivery ? [right, left] : [left, right]));
        deliver(last, ...(reverseDelivery ? [left, right] : [right, left]));
        expect(semantic(first)).toBe(semantic(last));
        expect(projectContacts(first).people).toHaveLength(0);
        expect(projectContacts(first).tombstones).toHaveLength(1);

        if (restoreAfter) {
          editContacts(first, replica('restorer'), [['ctPeople', aliases[(tombstoneIndex + 1) % 3], 'exists', true]]);
          deliver(last, first);
          expect(semantic(first)).toBe(semantic(last));
          const live = projectContacts(first);
          expect(live.people).toHaveLength(1);
          expect(live.tombstones).toHaveLength(0);
          expect(live.people[0].archived).toBe(true);
          for (const id of aliases) expect(live.resolution.get(id)).toBe(live.people[0].id);
        }
      } finally { [base, left, right, first, last].forEach(doc => doc.destroy()); }
    }), settings);
});

test('merges never grant public permission over an unapproved phone or email, locally or concurrently', () => {
  fc.assert(fc.property(
    identities,
    fc.string({ minLength: 1, maxLength: 20 }),
    fc.string({ minLength: 1, maxLength: 20 }),
    fc.boolean(),
    fc.boolean(),
    fc.boolean(),
    fc.boolean(),
    ([a, b], phoneA, phoneB, allowA, allowB, bNewer, concurrent) => {
      const base = new Y.Doc(), seed = replica('seed');
      const left = new Y.Doc(), right = new Y.Doc(), first = new Y.Doc(), last = new Y.Doc();
      try {
        const approvedPhones = new Set<string>();
        const approvedEmails = new Set<string>();
        const emailA = phoneA + '@a.test', emailB = phoneB + '@b.test';
        const firstId = bNewer ? a : b;
        const secondId = bNewer ? b : a;
        const firstData = bNewer
          ? { displayName: 'A', workPhone: phoneA, workEmail: emailA, allowPublicPhone: allowA, allowPublicEmail: allowA }
          : { displayName: 'B', workPhone: phoneB, workEmail: emailB, allowPublicPhone: allowB, allowPublicEmail: allowB };
        const secondData = bNewer
          ? { displayName: 'B', workPhone: phoneB, workEmail: emailB, allowPublicPhone: allowB, allowPublicEmail: allowB }
          : { displayName: 'A', workPhone: phoneA, workEmail: emailA, allowPublicPhone: allowA, allowPublicEmail: allowA };
        addContactRecord(base, seed, 'ctPeople', firstData, undefined, firstId);
        addContactRecord(base, seed, 'ctPeople', secondData, undefined, secondId);
        if (allowA) { approvedPhones.add(phoneA); approvedEmails.add(emailA); }
        if (allowB) { approvedPhones.add(phoneB); approvedEmails.add(emailB); }

        if (!concurrent) {
          const before = projectContacts(base);
          const preview = previewContactMerge(before, a, b)!;
          expect(preview).not.toBeNull();
          mergeContacts(base, seed, a, b);
          const merged = projectContacts(base).people[0];
          expect(merged.allowPublicPhone).toBe(preview.chosen.get('allowPublicPhone'));
          expect(merged.allowPublicEmail).toBe(preview.chosen.get('allowPublicEmail'));
          expect(merged.archived).toBe(preview.chosen.get('archived'));
          if (merged.allowPublicPhone) expect(approvedPhones.has(merged.workPhone)).toBe(true);
          if (merged.allowPublicEmail) expect(approvedEmails.has(merged.workEmail)).toBe(true);
        } else {
          deliver(left, base);
          deliver(right, base);
          // Left merges while right concurrently sets an unapproved private phone/email on the other alias with a higher clock
          mergeContacts(left, replica('merger'), a, b);
          const unapprovedPhone = 'PRIVATE-' + phoneA + '-' + phoneB;
          const unapprovedEmail = 'private-' + emailA;
          const peer = { writer: 'peer-high', clock: seed.clock + 10 };
          editContacts(right, peer, [
            ['ctPeople', secondId, 'workPhone', unapprovedPhone],
            ['ctPeople', secondId, 'workEmail', unapprovedEmail],
          ]);
          deliver(first, left, right);
          deliver(last, right, left);
          expect(semantic(first)).toBe(semantic(last));
          const merged = projectContacts(first).people[0];
          expect(merged.workPhone).toBe(unapprovedPhone);
          expect(merged.workEmail).toBe(unapprovedEmail);
          expect(merged.allowPublicPhone).toBe(false);
          expect(merged.allowPublicEmail).toBe(false);
        }
      } finally { [base, left, right, first, last].forEach(doc => doc.destroy()); }
    }), settings);
});

test('public permission fails closed across arbitrary edits, approvals, merges, undos, concurrent syncs, archive restores, and legacy records', () => {
  type Step =
    | { kind: 'editPhone'; side: 0 | 1; target: 0 | 1 | 2; value: string }
    | { kind: 'editEmail'; side: 0 | 1; target: 0 | 1 | 2; value: string }
    | { kind: 'approvePhone'; side: 0 | 1; target: 0 | 1 | 2; explicit: boolean }
    | { kind: 'approveEmail'; side: 0 | 1; target: 0 | 1 | 2; explicit: boolean }
    | { kind: 'revokePhone'; side: 0 | 1; target: 0 | 1 | 2 }
    | { kind: 'revokeEmail'; side: 0 | 1; target: 0 | 1 | 2 }
    | { kind: 'merge'; side: 0 | 1; a: 0 | 1 | 2; b: 0 | 1 | 2 }
    | { kind: 'undo'; side: 0 | 1 }
    | { kind: 'sync'; dir: 0 | 1 | 2 }
    | { kind: 'legacy'; side: 0 | 1; target: 0 | 1 | 2; phone: string; email: string }
    | { kind: 'archiveRestore'; side: 0 | 1 };

  const sideArb = fc.constantFrom<0 | 1>(0, 1);
  const idxArb = fc.constantFrom<0 | 1 | 2>(0, 1, 2);
  const phoneArb = fc.constantFrom('', '+1-555-0001', '+1-555-0002', '+1-555-PRIV', '+1-555-HOME');
  const emailArb = fc.constantFrom('', 'a@pub.test', 'b@pub.test', 'priv@home.test', 'secret@home.test');
  const stepArb: fc.Arbitrary<Step> = fc.oneof(
    fc.record({ kind: fc.constant('editPhone' as const), side: sideArb, target: idxArb, value: phoneArb }),
    fc.record({ kind: fc.constant('editEmail' as const), side: sideArb, target: idxArb, value: emailArb }),
    fc.record({ kind: fc.constant('approvePhone' as const), side: sideArb, target: idxArb, explicit: fc.boolean() }),
    fc.record({ kind: fc.constant('approveEmail' as const), side: sideArb, target: idxArb, explicit: fc.boolean() }),
    fc.record({ kind: fc.constant('revokePhone' as const), side: sideArb, target: idxArb }),
    fc.record({ kind: fc.constant('revokeEmail' as const), side: sideArb, target: idxArb }),
    fc.record({ kind: fc.constant('merge' as const), side: sideArb, a: idxArb, b: idxArb }),
    fc.record({ kind: fc.constant('undo' as const), side: sideArb }),
    fc.record({ kind: fc.constant('sync' as const), dir: fc.constantFrom<0 | 1 | 2>(0, 1, 2) }),
    fc.record({ kind: fc.constant('legacy' as const), side: sideArb, target: idxArb, phone: phoneArb, email: emailArb }),
    fc.record({ kind: fc.constant('archiveRestore' as const), side: sideArb }),
  );

  fc.assert(fc.property(fc.array(stepArb, { minLength: 1, maxLength: 16 }), steps => {
    const ids = ['p0', 'p1', 'p2'] as const;
    const base = new Y.Doc();
    const seed = replica('seed');
    for (const id of ids) {
      addContactRecord(base, seed, 'ctPeople', {
        displayName: 'Person ' + id, workPhone: '+1-555-INIT-' + id, workEmail: id + '@init.test',
        allowPublicPhone: false, allowPublicEmail: false,
      }, undefined, id);
    }
    const docs = [clone(base), clone(base)] as const;
    const reps = [replica('peer-a'), replica('peer-b')] as const;
    const origins = [Symbol('a'), Symbol('b')] as const;
    const undos = [
      new Y.UndoManager([docs[0].getMap('ctPeople'), docs[0].getMap('ctPersonForwards')], { trackedOrigins: new Set([origins[0]]), captureTimeout: 0 }),
      new Y.UndoManager([docs[1].getMap('ctPeople'), docs[1].getMap('ctPersonForwards')], { trackedOrigins: new Set([origins[1]]), captureTimeout: 0 }),
    ] as const;

    const approvedPhones = new Map<string, Set<string>>();
    const approvedEmails = new Map<string, Set<string>>();
    const recordApproved = (map: Map<string, Set<string>>, aliases: readonly string[], val: string) => {
      for (const alias of aliases) {
        let set = map.get(alias);
        if (!set) map.set(alias, set = new Set());
        set.add(val);
      }
    };
    const checkDoc = (doc: Y.Doc) => {
      const projection = projectContacts(doc);
      for (const person of projection.people) {
        if (person.allowPublicPhone) {
          const allowed = person.aliases.some(alias => approvedPhones.get(alias)?.has(person.workPhone));
          expect(allowed).toBe(true);
        }
        if (person.allowPublicEmail) {
          const allowed = person.aliases.some(alias => approvedEmails.get(alias)?.has(person.workEmail));
          expect(allowed).toBe(true);
        }
      }
    };

    try {
      for (const step of steps) {
        if (step.kind === 'sync') {
          if (step.dir === 0 || step.dir === 2) deliver(docs[0], docs[1]);
          if (step.dir === 1 || step.dir === 2) deliver(docs[1], docs[0]);
        } else if (step.kind === 'undo') {
          undos[step.side].undo();
        } else if (step.kind === 'archiveRestore') {
          const restored = new Y.Doc();
          try {
            restoreContactsArchive(restored, collectContacts(docs[step.side]));
            checkDoc(restored);
          } finally { restored.destroy(); }
        } else if (step.kind === 'legacy') {
          const id = ids[step.target];
          const people = docs[step.side].getMap('ctPeople');
          const t = ++reps[step.side].clock + 100;
          people.set(tupleKey([id, 'workPhone', crypto.randomUUID()]), { v: step.phone, t, writer: 'legacy-' + step.side });
          people.set(tupleKey([id, 'workEmail', crypto.randomUUID()]), { v: step.email, t, writer: 'legacy-' + step.side });
          people.set(tupleKey([id, 'allowPublicPhone', crypto.randomUUID()]), { v: true, t: t + 1, writer: 'legacy-' + step.side });
          people.set(tupleKey([id, 'allowPublicEmail', crypto.randomUUID()]), { v: true, t: t + 1, writer: 'legacy-' + step.side });
        } else if (step.kind === 'merge') {
          const dir = projectContacts(docs[step.side]);
          const ra = dir.resolution.get(ids[step.a]);
          const rb = dir.resolution.get(ids[step.b]);
          if (ra && rb && ra !== rb) {
            mergeContacts(docs[step.side], reps[step.side], ra, rb, origins[step.side]);
          }
        } else {
          const doc = docs[step.side];
          const rep = reps[step.side];
          const origin = origins[step.side];
          const dir = projectContacts(doc);
          const resolved = dir.resolution.get(ids[step.target]);
          const person = resolved ? dir.byPerson.get(resolved) : undefined;
          if (!person) continue;
          if (step.kind === 'editPhone') {
            editContacts(doc, rep, [['ctPeople', person.id, 'workPhone', step.value]], origin);
          } else if (step.kind === 'editEmail') {
            editContacts(doc, rep, [['ctPeople', person.id, 'workEmail', step.value]], origin);
          } else if (step.kind === 'approvePhone') {
            recordApproved(approvedPhones, person.aliases, person.workPhone);
            const writes = step.explicit
              ? [['ctPeople', person.id, 'allowPublicPhone', true], ['ctPeople', person.id, 'publicPhoneApproved', person.workPhone]] as const
              : [['ctPeople', person.id, 'allowPublicPhone', true]] as const;
            editContacts(doc, rep, writes, origin);
          } else if (step.kind === 'approveEmail') {
            recordApproved(approvedEmails, person.aliases, person.workEmail);
            const writes = step.explicit
              ? [['ctPeople', person.id, 'allowPublicEmail', true], ['ctPeople', person.id, 'publicEmailApproved', person.workEmail]] as const
              : [['ctPeople', person.id, 'allowPublicEmail', true]] as const;
            editContacts(doc, rep, writes, origin);
          } else if (step.kind === 'revokePhone') {
            editContacts(doc, rep, [['ctPeople', person.id, 'allowPublicPhone', false]], origin);
          } else if (step.kind === 'revokeEmail') {
            editContacts(doc, rep, [['ctPeople', person.id, 'allowPublicEmail', false]], origin);
          }
        }
        checkDoc(docs[0]);
        checkDoc(docs[1]);
      }
      deliver(docs[0], docs[1]);
      deliver(docs[1], docs[0]);
      expect(semantic(docs[0])).toBe(semantic(docs[1]));
      checkDoc(docs[0]);
      const finalRestored = new Y.Doc();
      try {
        restoreContactsArchive(finalRestored, collectContacts(docs[0]));
        expect(semantic(finalRestored)).toBe(semantic(docs[0]));
        checkDoc(finalRestored);
      } finally { finalRestored.destroy(); }
    } finally {
      undos[0].destroy(); undos[1].destroy();
      docs[0].destroy(); docs[1].destroy();
      base.destroy();
    }
  }), settings);
});
