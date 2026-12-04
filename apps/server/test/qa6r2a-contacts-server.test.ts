import * as Y from 'yjs';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { addContactRecord, contactText, editContacts, mergeContacts, projectContacts } from '@inkwell/shared/modules/contacts';
import {
  addSheetRow, createCallSheet, daySource, draftDigest, editCallSheet, projectCallSheets, publicContactBasis,
} from '@inkwell/shared/modules/call-sheets';
import { createSchedule, createShootDay, projectSchedule } from '@inkwell/shared/modules/shooting-schedule';

vi.hoisted(() => { process.env.DB_FILE = ':memory:'; });
const { app } = await import('../src/index.js');
const { createSession } = await import('../src/auth.js');
const { db } = await import('../src/db.js');
const { saveState, generationFor } = await import('../src/collab.js');
const { loadState } = await import('../src/kernel/sync/updates.js');

const cookies = new Map<string, string>();
const get = (path: string, user = 'owner') => app.request(path, { headers: { Cookie: cookies.get(user) ?? '' } });
const post = (path: string, data?: unknown, user = 'owner') => app.request(path, {
  method: 'POST',
  headers: { Cookie: cookies.get(user) ?? '', ...(data === undefined ? {} : { 'Content-Type': 'application/json' }) },
  ...(data === undefined ? {} : { body: JSON.stringify(data) }),
});

let sourceProjectId = 'qa6r2a-src';
let sheetId = '';
let releaseId = '';
let grantToken = '';
let survivorId = 'a-survivor';
let aliasId = 'b-alias';
let archivedId = 'c-archived';
let tombstoneId = 'd-tombstone';

beforeAll(async () => {
  db.prepare('INSERT INTO users(id,email,name,password_hash,is_admin,created_at) VALUES (?,?,?,?,0,1)')
    .run('owner', 'owner@qa6r2a.test', 'Owner', 'unused');
  cookies.set('owner', 'inkwell_session=' + createSession('owner'));
  db.prepare('INSERT INTO projects(id,name,owner_id,created_at,updated_at) VALUES (?,?,?,1,1)')
    .run(sourceProjectId, 'QA6R2A Source', 'owner');

  const doc = new Y.Doc();
  const replica = { writer: 'seed', clock: 0 };
  try {
    addContactRecord(doc, replica, 'ctPeople', { displayName: 'Alex', workPhone: '+1-100', allowPublicPhone: true }, undefined, survivorId);
    addContactRecord(doc, replica, 'ctPeople', { displayName: 'Alex Alias', workPhone: '+1-200' }, undefined, aliasId);
    addContactRecord(doc, replica, 'ctPeople', { displayName: 'Archived Person', archived: true }, undefined, archivedId);
    addContactRecord(doc, replica, 'ctPeople', { displayName: 'Removed Person' }, undefined, tombstoneId);
    doc.getText(contactText(aliasId)).insert(0, 'Merged alias note');
    doc.getText(contactText(tombstoneId)).insert(0, 'Tombstone note');
    mergeContacts(doc, replica, survivorId, aliasId);
    editContacts(doc, replica, [['ctPeople', tombstoneId, 'exists', false]]);

    const dept = addContactRecord(doc, replica, 'ctDepartments', { name: 'Camera' });
    addContactRecord(doc, replica, 'ctCrew', { personId: aliasId, departmentId: dept, job: 'DP', startDate: null, endDate: null });

    const sched = createSchedule(doc, replica, 'Schedule', []);
    createShootDay(doc, replica, sched, 'Day 1', 'America/Toronto', undefined, {
      date: '2026-11-29', generalCall: { minute: 420, dayOffset: 0, fold: null },
    });
    const day = projectSchedule(doc).days[0];
    sheetId = createCallSheet(doc, replica, day);
    const recipient = addSheetRow(doc, replica, sheetId, 'csRecipients', {
      displayName: 'Alex Copy', contactId: aliasId, phone: '+1-100', call: { minute: 380, dayOffset: 0, fold: null },
    });
    const card = addSheetRow(doc, replica, sheetId, 'csPublicContacts', {
      label: 'Office', phone: '+1-100', email: '', contactId: aliasId,
    });
    const regs = projectCallSheets(doc).registers.get('csPublicContacts')!;
    editCallSheet(doc, replica, [
      ['csPublicContacts', card, 'approved', true],
      ['csPublicContacts', card, 'approval', {
        label: 'Office', phone: '+1-100', email: '', basis: publicContactBasis(regs, card),
      }],
    ]);
    saveState('project:' + sourceProjectId, doc);

    const before = projectCallSheets(doc).sheets[0];
    const pub = await post(`/api/projects/${sourceProjectId}/callsheets/${sheetId}/publish`, {
      key: crypto.randomUUID(), draftHash: await draftDigest(before), dayHash: daySource(day).sourceHash, acknowledge: true,
    });
    expect(pub.ok).toBe(true);
    releaseId = ((await pub.json()) as { release: { id: string } }).release.id;
    const grantRes = await post(`/api/projects/${sourceProjectId}/callsheets/releases/${releaseId}/grants`, { recipientId: recipient });
    expect(grantRes.ok).toBe(true);
    grantToken = ((await grantRes.json()) as { grant: { url: string } }).grant.url.split('/').at(-1)!;
  } finally { doc.destroy(); }
});

afterAll(() => { db.close(); });

test('CT9 & CT5: project duplication remaps merged contacts, aliases, tombstones, draft links, approved public cards, and copied releases with zero active grants', async () => {
  const dup = await post(`/api/projects/${sourceProjectId}/duplicate`);
  expect(dup.ok).toBe(true);
  const { project } = (await dup.json()) as { project: { id: string } };

  const copyDoc = new Y.Doc();
  try {
    const state = loadState('project:' + project.id);
    expect(state).not.toBeNull();
    Y.applyUpdate(copyDoc, state!);

    const dir = projectContacts(copyDoc);
    const sheet = projectCallSheets(copyDoc).sheets[0];
    // Merged survivor + archived person stay intact; tombstone preserved.
    expect(dir.people).toHaveLength(2);
    expect(dir.tombstones).toHaveLength(1);
    expect(dir.tombstones[0].displayName).toBe('Removed Person');
    const mergedPerson = dir.people.find(p => p.aliases.length === 2)!;
    expect(mergedPerson.id).not.toBe(survivorId);
    expect(mergedPerson.notes).toEqual([{ id: mergedPerson.aliases[1], text: 'Merged alias note', invalid: false }]);

    // Draft recipient & public contact card point to the remapped alias and resolve to the remapped survivor.
    const copiedRecipient = sheet.recipients[0];
    expect(copiedRecipient.contactId).toBe(mergedPerson.aliases[1]);
    expect(dir.resolution.get(copiedRecipient.contactId!)).toBe(mergedPerson.id);
    expect(copiedRecipient.call).toEqual({ minute: 380, dayOffset: 0, fold: null });
    expect(sheet.publicContacts[0].approved).toBe(true);
    expect(sheet.publicContacts[0].contactId).toBe(mergedPerson.aliases[1]);

    // Copied release snapshot uses the same remapped alias contactId and has zero active grants.
    const releasesRes = await get(`/api/projects/${project.id}/callsheets/${sheet.id}/releases`);
    expect(releasesRes.status).toBe(200);
    const { releases } = (await releasesRes.json()) as { releases: { id: string; copied: boolean }[] };
    expect(releases).toHaveLength(1);
    expect(releases[0].copied).toBe(true);
    expect(releases[0].id).not.toBe(releaseId);
    const snapRes = await get(`/api/projects/${project.id}/callsheets/releases/${releases[0].id}/snapshot`);
    expect(snapRes.status).toBe(200);
    const { sheet: snapSheet } = (await snapRes.json()) as { sheet: { recipients: { contactId: string }[]; publicContacts: { contactId: string }[] } };
    expect(snapSheet.recipients[0].contactId).toBe(mergedPerson.aliases[1]);
    expect(snapSheet.publicContacts[0].contactId).toBe(mergedPerson.aliases[1]);

    const grantsRes = await get(`/api/projects/${project.id}/callsheets/releases/${releases[0].id}/grants`);
    expect(grantsRes.status).toBe(200);
    expect(await grantsRes.json()).toEqual({ grants: [] });
    expect((await post(`/api/projects/${project.id}/callsheets/releases/${releases[0].id}/grants`, { recipientId: null })).status).toBe(404);
  } finally { copyDoc.destroy(); }
});

test('CT14 & CT5: Contacts archive restore advances generation without altering published Call Sheet releases or active grants', async () => {
  const beforePublic = await app.request(`/api/public/callsheets/${grantToken}/view`);
  expect(beforePublic.status).toBe(200);
  const frozenJson = await beforePublic.json();

  const archiveRes = await get(`/api/projects/${sourceProjectId}/contacts/archive`);
  expect(archiveRes.status).toBe(200);
  const archive = await archiveRes.json();
  const genBefore = generationFor('project:' + sourceProjectId);

  const restoreRes = await post(`/api/projects/${sourceProjectId}/contacts/archive`, archive);
  expect(restoreRes.status).toBe(200);
  expect(generationFor('project:' + sourceProjectId)).not.toBe(genBefore);

  // Published release and public link remain identical.
  const afterPublic = await app.request(`/api/public/callsheets/${grantToken}/view`);
  expect(afterPublic.status).toBe(200);
  expect(await afterPublic.json()).toEqual(frozenJson);
});

test('CT15: strict Contacts export options reject conflicting, repeated, duplicate-ID, and unknown parameters', async () => {
  const base = `/api/projects/${sourceProjectId}/contacts/`;
  const badCsv = [
    'csv?unknown=1',
    'csv?phone=true&phone=true',
    'csv?email=yes',
    'csv?department=d1&departments=["d1"]',
    'csv?departments=["d1","d1"]',
    'csv?people=[]',
    'csv?people=["p1","p1"]',
    'csv?people=' + encodeURIComponent(JSON.stringify(Array.from({ length: 101 }, (_, i) => 'p' + i))),
    'pdf?unknown=1',
    'pdf?department=d1&departments=["d1"]',
    'archive?phone=true',
    'archive?archived=true',
    'archive?unknown=1',
  ];
  for (const query of badCsv) {
    expect((await get(base + query)).status, query).toBe(400);
  }
});
