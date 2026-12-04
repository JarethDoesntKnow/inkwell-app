import fc from 'fast-check';
import { expect, test } from 'vitest';
import * as Y from 'yjs';
import {
  applyOfflineReplay, compareBytewise, extractOfflineReplay, registerHeads, tupleKey,
} from '@inkwell/shared/kernel';
import {
  addSheetRow, createCallSheet, duplicateCallSheets, editCallSheet, projectCallSheets, publicContactBasis,
  sheetText,
} from '@inkwell/shared/modules/call-sheets';
import {
  addContactRecord, collectContacts, contactsRestoreScope, contactText, departmentOrder, duplicateContacts,
  editContacts, mergeContacts, moveDepartment, previewContactMerge, projectContacts, refreshDepartmentPositions,
  restoreContactsArchive,
} from '@inkwell/shared/modules/contacts';
import { createSchedule, createShootDay, editSchedule, projectSchedule } from '@inkwell/shared/modules/shooting-schedule';

const runs = {
  numRuns: Number(process.env.FUZZ_RUNS ?? 150),
  ...(process.env.FUZZ_SEED ? { seed: Number(process.env.FUZZ_SEED) } : {}),
};
const replica = (writer: string) => ({ writer, clock: 0 });
const clone = (doc: Y.Doc) => {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  return copy;
};
const sync = (docs: Y.Doc[], order: number[]) => {
  const updates = docs.map(doc => Y.encodeStateAsUpdate(doc));
  for (const index of order) for (const doc of docs) Y.applyUpdate(doc, updates[index]);
};

test('every Contacts register (live and hidden) flags distinct concurrent heads and keeps equal values quiet in both delivery orders', () => {
  type Case = {
    map: 'ctPeople' | 'ctDepartments' | 'ctCrew' | 'ctCasting';
    field: string;
    a: unknown;
    b: unknown;
    hidden?: boolean;
  };
  const cases: Case[] = [
    { map: 'ctPeople', field: 'displayName', a: 'Alex A', b: 'Alex B' },
    { map: 'ctPeople', field: 'company', a: 'North', b: 'South' },
    { map: 'ctPeople', field: 'workPhone', a: '+1-100', b: '+1-200' },
    { map: 'ctPeople', field: 'workEmail', a: 'a@test.invalid', b: 'b@test.invalid' },
    { map: 'ctPeople', field: 'archived', a: true, b: false },
    { map: 'ctPeople', field: 'allowPublicPhone', a: true, b: false },
    { map: 'ctPeople', field: 'allowPublicEmail', a: true, b: false },
    { map: 'ctPeople', field: 'exists', a: true, b: false },
    { map: 'ctPeople', field: 'company', a: 'Hidden A', b: 'Hidden B', hidden: true },
    { map: 'ctDepartments', field: 'name', a: 'Camera', b: 'Lighting' },
    { map: 'ctDepartments', field: 'placement', a: { parentId: null, rank: 'a0' }, b: { parentId: null, rank: 'a1' } },
    { map: 'ctDepartments', field: 'exists', a: true, b: false },
    { map: 'ctDepartments', field: 'name', a: 'Hidden Dept A', b: 'Hidden Dept B', hidden: true },
    { map: 'ctCrew', field: 'personId', a: 'p1', b: 'p2' },
    { map: 'ctCrew', field: 'departmentId', a: 'd1', b: 'd2' },
    { map: 'ctCrew', field: 'job', a: 'Gaffer', b: 'Best Boy' },
    { map: 'ctCrew', field: 'placement', a: { parentId: 'd1', rank: 'a0' }, b: { parentId: 'd1', rank: 'a1' } },
    { map: 'ctCrew', field: 'startDate', a: '2026-11-01', b: '2026-11-05' },
    { map: 'ctCrew', field: 'endDate', a: '2026-11-10', b: '2026-11-20' },
    { map: 'ctCrew', field: 'exists', a: true, b: false },
    { map: 'ctCrew', field: 'job', a: 'Hidden Crew A', b: 'Hidden Crew B', hidden: true },
    { map: 'ctCasting', field: 'personId', a: 'p1', b: 'p2' },
    { map: 'ctCasting', field: 'characterId', a: 'c1', b: 'c2' },
    { map: 'ctCasting', field: 'kind', a: 'principal', b: 'double' },
    { map: 'ctCasting', field: 'startDate', a: '2026-11-01', b: '2026-11-05' },
    { map: 'ctCasting', field: 'endDate', a: '2026-11-10', b: '2026-11-20' },
    { map: 'ctCasting', field: 'exists', a: true, b: false },
    { map: 'ctCasting', field: 'kind', a: 'voice', b: 'stand-in', hidden: true },
  ];

  fc.assert(fc.property(fc.constantFrom(...cases), fc.boolean(), (item, equal) => {
    const base = new Y.Doc();
    const seed = replica('seed');
    try {
      addContactRecord(base, seed, 'ctPeople', { displayName: 'One' }, undefined, 'p1');
      addContactRecord(base, seed, 'ctPeople', { displayName: 'Two' }, undefined, 'p2');
      addContactRecord(base, seed, 'ctDepartments', { name: 'D1' }, undefined, 'd1');
      addContactRecord(base, seed, 'ctDepartments', { name: 'D2' }, undefined, 'd2');
      const id = item.map === 'ctPeople'
        ? addContactRecord(base, seed, 'ctPeople', { displayName: 'Target' })
        : item.map === 'ctDepartments'
          ? addContactRecord(base, seed, 'ctDepartments', { name: 'Target Dept' })
          : item.map === 'ctCrew'
            ? addContactRecord(base, seed, 'ctCrew', { personId: 'p1', departmentId: 'd1', job: 'Init', startDate: null, endDate: null })
            : addContactRecord(base, seed, 'ctCasting', { personId: 'p1', characterId: 'c1', kind: 'other', startDate: null, endDate: null });
      if (item.hidden) editContacts(base, seed, [[item.map, id, 'exists', false]]);
      const left = clone(base), right = clone(base);
      try {
        const valB = equal ? item.a : item.b;
        editContacts(left, replica('alpha'), [[item.map, id, item.field, item.a]]);
        editContacts(right, replica('zeta'), [[item.map, id, item.field, valB]]);
        const ab = clone(base), ba = clone(base);
        try {
          Y.applyUpdate(ab, Y.encodeStateAsUpdate(left));
          Y.applyUpdate(ab, Y.encodeStateAsUpdate(right));
          Y.applyUpdate(ba, Y.encodeStateAsUpdate(right));
          Y.applyUpdate(ba, Y.encodeStateAsUpdate(left));
          const pa = projectContacts(ab), pb = projectContacts(ba);
          const warningsFor = (dir: ReturnType<typeof projectContacts>) => {
            if (item.hidden || (item.field === 'exists' && !equal)) {
              const hidden = dir.hiddenConflicts.find(entry => entry.map === item.map && entry.id === id);
              if (hidden) return hidden.warnings;
            }
            if (item.map === 'ctPeople') return dir.byPerson.get(id)?.warnings ?? [];
            if (item.map === 'ctDepartments') return dir.byDepartment.get(id)?.warnings ?? [];
            if (item.map === 'ctCrew') return dir.crew.find(row => row.id === id)?.warnings ?? [];
            return dir.casting.find(row => row.id === id)?.warnings ?? [];
          };
          expect(warningsFor(pa)).toEqual(warningsFor(pb));
          if (equal) expect(warningsFor(pa)).not.toContain('Conflicting ' + item.field);
          else expect(warningsFor(pa)).toContain('Conflicting ' + item.field);
        } finally { ab.destroy(); ba.destroy(); }
      } finally { left.destroy(); right.destroy(); }
    } finally { base.destroy(); }
  }), runs);
});

test('merge-class supersede handles 3-way merges, legacy ops, unseen peer edits, and undo across delivery orders', () => {
  fc.assert(fc.property(
    fc.shuffledSubarray(['a|1', 'b|2', 'c|3'], { minLength: 3, maxLength: 3 }),
    fc.constantFrom('displayName', 'workPhone', 'workEmail', 'company', 'archived', 'allowPublicPhone', 'allowPublicEmail'),
    fc.shuffledSubarray([0, 1, 2], { minLength: 3, maxLength: 3 }),
    fc.boolean(),
    ([id1, id2, id3], field, order, writeOnAlias) => {
      const base = new Y.Doc();
      const seed = replica('seed');
      const v1 = field.startsWith('allow') || field === 'archived' ? true : 'first';
      const v2 = field.startsWith('allow') || field === 'archived' ? false : 'second';
      const v3 = field.startsWith('allow') || field === 'archived' ? true : 'third';
      const resolved = field.startsWith('allow') || field === 'archived' ? false : 'resolved';
      const unseen = field.startsWith('allow') || field === 'archived' ? true : 'unseen-peer';
      try {
        addContactRecord(base, seed, 'ctPeople', { displayName: 'One' }, undefined, id1);
        addContactRecord(base, seed, 'ctPeople', { displayName: 'Two' }, undefined, id2);
        addContactRecord(base, seed, 'ctPeople', { displayName: 'Three' }, undefined, id3);
        base.getMap('ctPeople').set(tupleKey([id1, field, crypto.randomUUID()]), { v: v1, t: 5, writer: 'legacy-w' });
        editContacts(base, replica('w2'), [['ctPeople', id2, field, v2]]);
        editContacts(base, replica('w3'), [['ctPeople', id3, field, v3]]);
        mergeContacts(base, seed, id1, id2);
        mergeContacts(base, seed, id2, id3);

        const survivor = [id1, id2, id3].sort(compareBytewise)[0];
        const alias = [id1, id2, id3].sort(compareBytewise)[2];
        const target = writeOnAlias ? alias : survivor;

        const editor = clone(base), peer = clone(base);
        const origin = Symbol('resolve');
        const undo = new Y.UndoManager(editor.getMap('ctPeople'), { trackedOrigins: new Set([origin]) });
        try {
          editContacts(editor, replica('editor'), [['ctPeople', target, field, resolved]], origin);
          expect(projectContacts(editor).byPerson.get(survivor)!.warnings).not.toContain('Conflicting ' + field);

          editContacts(peer, replica('peer'), [['ctPeople', id2, field, unseen]]);

          const docs = [clone(base), clone(base), clone(base)];
          const updates = [Y.encodeStateAsUpdate(editor), Y.encodeStateAsUpdate(peer), Y.encodeStateAsUpdate(base)];
          try {
            for (const i of order) for (const d of docs) Y.applyUpdate(d, updates[i]);
            const projected = docs.map(d => projectContacts(d).byPerson.get(survivor)!);
            for (const p of projected) {
              expect(p.id).toBe(survivor);
              expect(p.warnings).toContain('Conflicting ' + field);
              const heads = registerHeads(p.fields.get(field)!).map(h => h.writer);
              expect(new Set(heads)).toEqual(new Set(['editor', 'peer']));
            }
            expect(projected[0].fields.get(field)!.map(v => v.operationId))
              .toEqual(projected[1].fields.get(field)!.map(v => v.operationId));

            undo.undo();
            Y.applyUpdate(docs[0], Y.encodeStateAsUpdate(editor));
            const afterUndo = projectContacts(docs[0]).byPerson.get(survivor)!;
            const writers = afterUndo.fields.get(field)!.map(v => v.writer);
            expect(writers).toContain('peer');
            expect(writers).not.toContain('editor');
          } finally { for (const d of docs) d.destroy(); }
        } finally { undo.destroy(); editor.destroy(); peer.destroy(); }
      } finally { base.destroy(); }
    },
  ), runs);
});

test('concurrent department reorder and rename converge with independent fields intact and same-register conflicts flagged', () => {
  fc.assert(fc.property(
    fc.shuffledSubarray([0, 1, 2], { minLength: 3, maxLength: 3 }),
    fc.string({ minLength: 1, maxLength: 24 }).filter(s => s.trim().length > 0),
    fc.string({ minLength: 1, maxLength: 24 }).filter(s => s.trim().length > 0),
    fc.boolean(),
    (order, renameA, renameB, alsoConflictReorder) => {
      const base = new Y.Doc();
      const seed = replica('seed');
      try {
        const d1 = addContactRecord(base, seed, 'ctDepartments', { name: 'Camera' });
        const d2 = addContactRecord(base, seed, 'ctDepartments', { name: 'Sound' });
        const d3 = addContactRecord(base, seed, 'ctDepartments', { name: 'Electric' });
        const p1 = clone(base), p2 = clone(base), p3 = clone(base);
        try {
          moveDepartment(p1, replica('p1'), d3, d1);
          editContacts(p2, replica('p2'), [['ctDepartments', d3, 'name', renameA]]);
          if (alsoConflictReorder) {
            moveDepartment(p3, replica('p3'), d3, d2);
          } else {
            editContacts(p3, replica('p3'), [['ctDepartments', d2, 'name', renameB]]);
          }

          sync([p1, p2, p3], order);
          const views = [p1, p2, p3].map(d => projectContacts(d));
          for (const view of views) {
            expect(view.departments.map(d => d.id)).toEqual(views[0].departments.map(d => d.id));
            expect(view.departments.map(d => d.name)).toEqual(views[0].departments.map(d => d.name));
            expect(view.departments).toHaveLength(3);
            expect(view.byDepartment.get(d3)!.name).toBe(renameA);
            if (!alsoConflictReorder) {
              expect(view.byDepartment.get(d3)!.warnings).toEqual([]);
              expect(view.departments[0].id).toBe(d3);
              expect(view.byDepartment.get(d2)!.name).toBe(renameB);
            } else {
              expect(view.byDepartment.get(d3)!.warnings).toContain('Conflicting placement');
              expect(view.byDepartment.get(d3)!.warnings).not.toContain('Conflicting name');
            }
          }
          const beforeBasis = departmentOrder(p1).basis;
          moveDepartment(p1, replica('p1'), d3, d2);
          moveDepartment(p1, replica('p1'), d3, d1);
          expect(departmentOrder(p1).basis).not.toBe(beforeBasis);
          expect(() => refreshDepartmentPositions(p1, replica('p1'), beforeBasis))
            .toThrow('Department order changed. Review the current order.');
          const currentBasis = departmentOrder(p1).basis;
          const expectedOrder = projectContacts(p1).departments.map(d => d.id);
          refreshDepartmentPositions(p1, replica('p1'), currentBasis);
          const refreshed = projectContacts(p1);
          expect(refreshed.departments.map(d => d.id)).toEqual(expectedOrder);
          expect(refreshed.byDepartment.get(d3)!.name).toBe(renameA);
          expect(refreshed.byDepartment.get(d3)!.warnings).toEqual([]);
        } finally { p1.destroy(); p2.destroy(); p3.destroy(); }
      } finally { base.destroy(); }
    },
  ), runs);
});

test('merges combined with archive/restore and project duplication preserve survivor order, conflicts, notes, and Call Sheets links', () => {
  fc.assert(fc.property(
    fc.shuffledSubarray(['alpha', 'beta', 'gamma'], { minLength: 3, maxLength: 3 }),
    fc.boolean(),
    fc.boolean(),
    ([id1, id2, id3], archiveFirst, restoreAfterArchive) => {
      const source = new Y.Doc(), target = new Y.Doc();
      const w1 = replica('w1'), w2 = replica('w2');
      try {
        addContactRecord(source, w1, 'ctPeople', { displayName: 'One', workPhone: '+111' }, undefined, id1);
        addContactRecord(source, w1, 'ctPeople', { displayName: 'Two', workPhone: '+222' }, undefined, id2);
        addContactRecord(source, w1, 'ctPeople', { displayName: 'Three', workPhone: '+333' }, undefined, id3);
        source.getText(contactText(id2)).insert(0, 'Alias note on ' + id2);
        if (archiveFirst) editContacts(source, w1, [['ctPeople', id2, 'archived', true]]);
        mergeContacts(source, w1, id1, id2);
        const survivor = compareBytewise(id1, id2) < 0 ? id1 : id2;
        if (archiveFirst && restoreAfterArchive) editContacts(source, w2, [['ctPeople', survivor, 'archived', false]]);

        const sched = createSchedule(source, w1, 'Main', []);
        createShootDay(source, w1, sched, 'Day 1', 'UTC', undefined, { date: '2026-11-29' });
        const sheet = createCallSheet(source, w1, projectSchedule(source).days[0]);
        const nonSurvivor = survivor === id1 ? id2 : id1;
        const recipient = addSheetRow(source, w1, sheet, 'csRecipients', {
          displayName: 'Copied Name', contactId: nonSurvivor, phone: '+999', call: { minute: 400, dayOffset: 0, fold: null },
        });
        const card = addSheetRow(source, w1, sheet, 'csPublicContacts', {
          label: 'Office', phone: '+111', email: 'office@test.invalid', contactId: nonSurvivor,
        });
        const regs = projectCallSheets(source).registers.get('csPublicContacts')!;
        editCallSheet(source, w1, [
          ['csPublicContacts', card, 'approved', true],
          ['csPublicContacts', card, 'approval', {
            label: 'Office', phone: '+111', email: 'office@test.invalid', basis: publicContactBasis(regs, card),
          }],
        ]);

        const archived = collectContacts(source);
        const restored = new Y.Doc();
        try {
          restoreContactsArchive(restored, archived);
          expect(projectContacts(restored).people.map(p => ({ id: p.id, aliases: p.aliases, archived: p.archived, warnings: p.warnings })))
            .toEqual(projectContacts(source).people.map(p => ({ id: p.id, aliases: p.aliases, archived: p.archived, warnings: p.warnings })));
        } finally { restored.destroy(); }

        const map = new Map<string, string>();
        const allocate = (oldId: string, newId?: string) => {
          if (!map.has(oldId)) map.set(oldId, newId ?? crypto.randomUUID());
          return map.get(oldId)!;
        };
        const schedMap = new Map<string, string>();
        const schedAlloc = (oldId: string) => {
          if (!schedMap.has(oldId)) schedMap.set(oldId, crypto.randomUUID());
          return schedMap.get(oldId)!;
        };
        duplicateContacts(source, target, allocate);
        duplicateCallSheets(source, target, new Map(), schedAlloc, projectSchedule(source).days, undefined, allocate);

        const srcDir = projectContacts(source), dstDir = projectContacts(target);
        const mappedSurvivor = allocate(survivor);
        const mappedAlias = allocate(nonSurvivor);
        expect(compareBytewise(mappedSurvivor, mappedAlias)).toBeLessThan(0);
        expect(dstDir.resolution.get(mappedAlias)).toBe(mappedSurvivor);
        expect(dstDir.byPerson.get(mappedSurvivor)!.archived).toBe(srcDir.byPerson.get(survivor)!.archived);
        expect(dstDir.byPerson.get(mappedSurvivor)!.warnings).toEqual(srcDir.byPerson.get(survivor)!.warnings);
        expect(dstDir.byPerson.get(mappedSurvivor)!.notes).toEqual([{ id: allocate(id2), text: 'Alias note on ' + id2, invalid: false }]);

        const dstSheet = projectCallSheets(target).sheets[0];
        const dstRecipient = dstSheet.recipients.find(r => r.displayName === 'Copied Name')!;
        expect(dstRecipient.id).not.toBe(recipient);
        expect(dstRecipient.contactId).toBe(mappedAlias);
        expect(dstDir.resolution.get(dstRecipient.contactId!)).toBe(mappedSurvivor);
        expect(dstRecipient.call).toEqual({ minute: 400, dayOffset: 0, fold: null });
        expect(dstSheet.publicContacts[0].approved).toBe(true);
        expect(dstSheet.publicContacts[0].contactId).toBe(mappedAlias);
      } finally { source.destroy(); target.destroy(); }
    },
  ), runs);
});

test('public contact card approval invalidates after edit-and-revert even in a single update batch', () => {
  const doc = new Y.Doc();
  const w1 = replica('coord'), w2 = replica('peer');
  try {
    const sched = createSchedule(doc, w1, 'Main', []);
    createShootDay(doc, w1, sched, 'Day 1', 'UTC');
    const sheet = createCallSheet(doc, w1, projectSchedule(doc).days[0]);
    const card = addSheetRow(doc, w1, sheet, 'csPublicContacts', {
      label: 'Office', phone: '+111', email: 'office@test.invalid', contactId: 'p1',
    });
    const regs = projectCallSheets(doc).registers.get('csPublicContacts')!;
    editCallSheet(doc, w1, [
      ['csPublicContacts', card, 'approved', true],
      ['csPublicContacts', card, 'approval', {
        label: 'Office', phone: '+111', email: 'office@test.invalid', basis: publicContactBasis(regs, card),
      }],
    ]);
    expect(projectCallSheets(doc).sheets[0].publicContacts[0].approved).toBe(true);

    const peer = clone(doc);
    try {
      editCallSheet(peer, w2, [['csPublicContacts', card, 'phone', '+999']]);
      editCallSheet(peer, w2, [['csPublicContacts', card, 'phone', '+111']]);
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer));
      expect(projectCallSheets(doc).sheets[0].publicContacts[0].phone).toBe('+111');
      expect(projectCallSheets(doc).sheets[0].publicContacts[0].approved).toBe(false);
    } finally { peer.destroy(); }
  } finally { doc.destroy(); }
});

test('CT14 replay filter drops all five Contacts maps and notes while keeping Schedule and Call Sheets edits', () => {
  const doc = new Y.Doc();
  const seed = replica('seed');
  try {
    const a = addContactRecord(doc, seed, 'ctPeople', { displayName: 'Alex' });
    const b = addContactRecord(doc, seed, 'ctPeople', { displayName: 'Blair' });
    const dept = addContactRecord(doc, seed, 'ctDepartments', { name: 'Sound' });
    const sched = createSchedule(doc, seed, 'Main', []);
    const day = createShootDay(doc, seed, sched, 'Original Day', 'UTC');
    const sheet = createCallSheet(doc, seed, projectSchedule(doc).days[0]);
    const archive = collectContacts(doc);
    const vector = Y.encodeStateVector(doc);
    const peer = clone(doc);
    const offline = replica('offline');
    try {
      editContacts(peer, offline, [['ctPeople', a, 'company', 'Queued Co']]);
      editContacts(peer, offline, [['ctDepartments', dept, 'name', 'Queued Sound']]);
      mergeContacts(peer, offline, a, b);
      peer.getText(contactText(a)).insert(0, 'Queued contact note');
      editSchedule(peer, offline, [['scDays', day, 'label', 'Queued Day']]);
      editCallSheet(peer, offline, [['csSheets', sheet, 'title', 'Queued Sheet']]);
      peer.getText(sheetText(sheet, 'notices')).insert(0, 'Queued sheet notice');

      const dirty = {
        maps: Object.fromEntries(['ctPeople', 'ctDepartments', 'ctPersonForwards', 'scDays', 'csSheets'].map(name => [
          name, [...peer.getMap(name).keys()].filter(key => !doc.getMap(name).has(key)),
        ])),
        texts: [contactText(a), sheetText(sheet, 'notices')],
      };
      const pending = extractOfflineReplay(peer, dirty, [contactsRestoreScope], vector);
      expect(pending.dropped).toBe(true);
      restoreContactsArchive(doc, archive);
      applyOfflineReplay(doc, pending.replay);

      const contacts = projectContacts(doc);
      expect(contacts.people).toHaveLength(2);
      expect(contacts.byPerson.get(a)!.company).toBe('');
      expect(contacts.byPerson.get(a)!.notes).toEqual([]);
      expect(contacts.byDepartment.get(dept)!.name).toBe('Sound');
      expect(projectSchedule(doc).days[0].label).toBe('Queued Day');
      expect(projectCallSheets(doc).sheets[0].title).toBe('Queued Sheet');
      expect(projectCallSheets(doc).sheets[0].notices).toBe('Queued sheet notice');
    } finally { peer.destroy(); }
  } finally { doc.destroy(); }
});

test('previewContactMerge matches committed merge survivor and field winners', () => {
  const doc = new Y.Doc();
  const w = replica('w');
  try {
    const a = addContactRecord(doc, w, 'ctPeople', { displayName: 'Alex A', workPhone: '+111' }, undefined, 'a');
    const b = addContactRecord(doc, w, 'ctPeople', { displayName: 'Alex B', workPhone: '+222' }, undefined, 'b');
    const preview = previewContactMerge(projectContacts(doc), a, b)!;
    expect(preview.id).toBe('a');
    mergeContacts(doc, w, a, b);
    const merged = projectContacts(doc).byPerson.get(preview.id)!;
    expect(merged.displayName).toBe(preview.chosen.get('displayName'));
    expect(merged.workPhone).toBe(preview.chosen.get('workPhone'));
  } finally { doc.destroy(); }
});
