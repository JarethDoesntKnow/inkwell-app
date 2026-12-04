import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { tupleKey } from '@inkwell/shared/kernel';
import { addContactRecord, contactText, editContacts } from '@inkwell/shared/modules/contacts';
import { addSheetRow, createCallSheet, daySource, draftDigest, editCallSheet, projectCallSheets } from '@inkwell/shared/modules/call-sheets';
import { createSchedule, createShootDay, projectSchedule } from '@inkwell/shared/modules/shooting-schedule';
import { contactsGuard } from '../src/modules/contacts/guard.js';
import { callSheetGuard } from '../src/modules/call-sheets/guard.js';
import { build } from '../../web/src/modules/contacts/graph.js';

vi.hoisted(() => { process.env.DB_FILE = ':memory:'; });
const { app } = await import('../src/index.js');
const { db, hashPassword } = await import('../src/db.js');
const { createSession } = await import('../src/auth.js');
const { generationFor, hocuspocus, saveState } = await import('../src/collab.js');

const project = 'qa6r2b-access-project';
const docName = 'project:' + project;
const endpoint = '/api/projects/' + project + '/contacts/';
const cookies = new Map<string, string>();
const baseDoc = new Y.Doc();
const replica = { writer: 'qa6r2b-server', clock: 0 };
const person = addContactRecord(baseDoc, replica, 'ctPeople', {
  displayName: 'QA Member',
  workPhone: '+1-555-SECRET-PHONE',
  workEmail: 'secret-mail@example.test',
  company: 'SECRET-CO',
  allowPublicPhone: true,
});
baseDoc.getText(contactText(person)).insert(0, 'SECRET-NOTES');

const req = (path: string, user: string, init?: RequestInit) => app.request(path, {
  ...init,
  headers: { ...(cookies.has(user) ? { Cookie: cookies.get(user)! } : {}), ...(init?.headers ?? {}) },
});

beforeAll(() => {
  const insert = db.prepare('INSERT INTO users(id,email,name,password_hash,is_admin,created_at) VALUES (?,?,?,?,?,1)');
  for (const [id, admin] of [['owner', 0], ['editor', 0], ['viewer', 0], ['admin', 1], ['outsider', 0]] as const) {
    insert.run(id, id + '@example.test', id, 'unused', admin);
    cookies.set(id, 'inkwell_session=' + createSession(id));
  }
  db.prepare('INSERT INTO projects(id,name,owner_id,created_at,updated_at) VALUES (?,?,?,1,1)').run(project, 'QA6R2B', 'owner');
  saveState(docName, baseDoc);
});

beforeEach(() => {
  db.prepare('UPDATE users SET disabled = 0, is_admin = 0 WHERE id IN (\'owner\',\'editor\',\'viewer\',\'outsider\')').run();
  db.prepare('UPDATE users SET disabled = 0, is_admin = 1 WHERE id = \'admin\'').run();
  db.prepare('UPDATE projects SET owner_id = \'owner\', password_hash = NULL WHERE id = ?').run(project);
  db.prepare('DELETE FROM project_members WHERE project_id = ?').run(project);
  const member = db.prepare('INSERT INTO project_members(project_id,user_id,role,added_at) VALUES (?,?,?,1)');
  member.run(project, 'editor', 'editor');
  member.run(project, 'viewer', 'viewer');
  saveState(docName, baseDoc);
});

afterAll(() => { baseDoc.destroy(); db.close(); });

test('CT12: role changes while streaming or waiting for withDoc block POST /contacts/archive', async () => {
  const original = await (await req(endpoint + 'archive', 'owner')).json();
  const replacement = structuredClone(original);
  replacement.contacts.rows = [];

  for (const scenario of ['demote-to-editor', 'demote-to-viewer', 'disable-user'] as const) {
    const gen = generationFor(docName);
    let started!: () => void;
    const reading = new Promise<void>(resolve => { started = resolve; });
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start(c) { controller = c; } });
    const raw = new Request('http://localhost' + endpoint + 'archive', {
      method: 'POST', headers: { Cookie: cookies.get('owner')! }, body, duplex: 'half',
    } as RequestInit);
    const getReader = body.getReader.bind(body);
    Object.defineProperty(body, 'getReader', { value() { started(); return getReader(); } });

    const pending = app.request(raw);
    expect(await Promise.race([reading.then(() => 'reading'), pending.then(r => r.status)])).toBe('reading');

    if (scenario === 'demote-to-editor') {
      db.prepare('UPDATE projects SET owner_id = \'editor\' WHERE id = ?').run(project);
      db.prepare('INSERT OR REPLACE INTO project_members(project_id,user_id,role,added_at) VALUES (?,\'owner\',\'editor\',1)').run(project);
    } else if (scenario === 'demote-to-viewer') {
      db.prepare('UPDATE projects SET owner_id = \'editor\' WHERE id = ?').run(project);
      db.prepare('INSERT OR REPLACE INTO project_members(project_id,user_id,role,added_at) VALUES (?,\'owner\',\'viewer\',1)').run(project);
    } else {
      db.prepare('UPDATE users SET disabled = 1 WHERE id = \'owner\'').run();
    }

    controller.enqueue(new TextEncoder().encode(JSON.stringify(replacement)));
    controller.close();
    const res = await pending;
    expect(res.status, scenario).toBe(scenario === 'disable-user' ? 401 : 403);
    expect(generationFor(docName)).toBe(gen);

    // Restore owner for next iteration
    db.prepare('UPDATE users SET disabled = 0 WHERE id = \'owner\'').run();
    db.prepare('UPDATE projects SET owner_id = \'owner\' WHERE id = ?').run(project);
    expect(await (await req(endpoint + 'archive', 'owner')).json()).toEqual(original);
  }

  // Also test role change AFTER body read, while withDoc awaits openDirectConnection
  const gen = generationFor(docName);
  const realOpen = hocuspocus.openDirectConnection.bind(hocuspocus);
  const spy = vi.spyOn(hocuspocus, 'openDirectConnection').mockImplementationOnce(async (...args) => {
    db.prepare('UPDATE projects SET owner_id = \'editor\' WHERE id = ?').run(project);
    return realOpen(...args);
  });
  try {
    const res = await req(endpoint + 'archive', 'owner', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(replacement),
    });
    expect(res.status).toBe(403);
    expect(generationFor(docName)).toBe(gen);
  } finally {
    spy.mockRestore();
  }
});

test('CT12: role, admin, disabled, and password-lock changes while rendering GET /contacts/pdf are honored', async () => {
  // 1. Viewer removed while PDF is rendering asynchronously
  const removedPending = req(endpoint + 'pdf', 'viewer');
  db.prepare('DELETE FROM project_members WHERE project_id = ? AND user_id = \'viewer\'').run(project);
  expect((await removedPending).status).toBe(403);

  // 2. Non-member admin demoted while PDF is rendering
  const adminPending = req(endpoint + 'pdf', 'admin');
  db.prepare('UPDATE users SET is_admin = 0 WHERE id = \'admin\'').run();
  expect((await adminPending).status).toBe(403);

  // 3. Viewer disabled while PDF is rendering
  db.prepare('INSERT OR REPLACE INTO project_members(project_id,user_id,role,added_at) VALUES (?,\'viewer\',\'viewer\',1)').run(project);
  const disabledPending = req(endpoint + 'pdf', 'viewer');
  db.prepare('UPDATE users SET disabled = 1 WHERE id = \'viewer\'').run();
  expect((await disabledPending).status).toBe(401);

  // 4. Project password-locked while viewer PDF is rendering
  db.prepare('UPDATE users SET disabled = 0 WHERE id = \'viewer\'').run();
  const lockedPending = req(endpoint + 'pdf', 'viewer');
  db.prepare('UPDATE projects SET password_hash = ? WHERE id = ?').run(hashPassword('secret'), project);
  expect((await lockedPending).status).toBe(423);
});

test('CT12: GET /contacts/csv and /contacts/archive enforce immediate role, disable, admin, and password-lock changes', async () => {
  for (const format of ['csv', 'archive'] as const) {
    expect((await req(endpoint + format, 'viewer')).status).toBe(200);
    expect((await req(endpoint + format, 'admin')).status).toBe(200);

    db.prepare('DELETE FROM project_members WHERE project_id = ? AND user_id = \'viewer\'').run(project);
    expect((await req(endpoint + format, 'viewer')).status).toBe(403);

    db.prepare('UPDATE users SET is_admin = 0 WHERE id = \'admin\'').run();
    expect((await req(endpoint + format, 'admin')).status).toBe(403);

    db.prepare('INSERT OR REPLACE INTO project_members(project_id,user_id,role,added_at) VALUES (?,\'viewer\',\'viewer\',1)').run(project);
    db.prepare('UPDATE projects SET password_hash = ? WHERE id = ?').run(hashPassword('secret'), project);
    expect((await req(endpoint + format, 'viewer')).status).toBe(423);

    db.prepare('UPDATE projects SET password_hash = NULL WHERE id = ?').run(project);
    db.prepare('UPDATE users SET disabled = 1 WHERE id = \'viewer\'').run();
    expect((await req(endpoint + format, 'viewer')).status).toBe(401);

    // Restore for next format
    db.prepare('UPDATE users SET disabled = 0 WHERE id = \'viewer\'').run();
    db.prepare('UPDATE users SET is_admin = 1 WHERE id = \'admin\'').run();
  }
});

test('CT10: sync guards reject malformed supersedes and malformed approval.basis while accepting valid conflict-resolution ops', () => {
  const live = new Y.Doc(), peer = new Y.Doc();
  const cGuard = contactsGuard();
  const sGuard = callSheetGuard({ db } as never);
  const actor = { id: 'owner', name: 'Owner' };
  const check = (guard: typeof cGuard, doc: Y.Doc, update: Uint8Array, userId = actor.id) => guard({
    name: docName, document: doc, update, structs: Y.decodeUpdate(update).structs,
    userId, owners: new Map([[peer.clientID, actor]]),
  });
  try {
    const id = addContactRecord(peer, { writer: 'owner', clock: 0 }, 'ctPeople', { displayName: 'Original' });
    const first = Y.encodeStateAsUpdate(peer);
    expect(() => check(cGuard, live, first)).not.toThrow();
    Y.applyUpdate(live, first);

    // Valid conflict-resolution write with supersedes passes contactsGuard
    editContacts(peer, { writer: 'owner', clock: 5 }, [['ctPeople', id, 'displayName', 'Resolved']]);
    const validResolve = Y.encodeStateAsUpdate(peer, Y.encodeStateVector(live));
    expect(() => check(cGuard, live, validResolve)).not.toThrow();
    Y.applyUpdate(live, validResolve);

    // Malformed supersedes rejected by contactsGuard
    const badContacts = new Y.Doc();
    Y.applyUpdate(badContacts, Y.encodeStateAsUpdate(live));
    const sv1 = Y.encodeStateVector(badContacts);
    badContacts.getMap('ctPeople').set(tupleKey([id, 'displayName', crypto.randomUUID()]), {
      v: 'Bad', t: 99, writer: 'owner', supersedes: ['not-a-uuid'],
    });
    expect(() => check(cGuard, live, Y.encodeStateAsUpdate(badContacts, sv1))).toThrow(/Invalid Contacts field/);
    badContacts.destroy();

    // Malformed approval.basis rejected by callSheetGuard
    const badSheet = new Y.Doc();
    badSheet.getMap('csPublicContacts').set(tupleKey(['card-1', 'approval', crypto.randomUUID()]), {
      v: { label: 'X', phone: '1', email: '', basis: ['not-a-uuid', null, null, null] },
      t: 1, writer: 'owner',
    });
    expect(() => check(sGuard, live, Y.encodeStateAsUpdate(badSheet))).toThrow(/Invalid Call Sheets field/);
    badSheet.destroy();
  } finally {
    live.destroy(); peer.destroy();
  }
});

test('CT6 CT10: persisted malformed approval.basis and supersedes fail closed across public call sheet JSON/PDF, exports, and graph', async () => {
  const damaged = new Y.Doc();
  const w = { writer: 'qa6r2b-damaged', clock: 0 };
  try {
    Y.applyUpdate(damaged, Y.encodeStateAsUpdate(baseDoc));
    const schedule = createSchedule(damaged, w, 'Prod', []);
    createShootDay(damaged, w, schedule, 'Day 1', 'America/Toronto', undefined, {
      date: '2026-11-29', generalCall: { minute: 420, dayOffset: 0, fold: null },
    });
    const day = projectSchedule(damaged).days[0];
    const sheetId = createCallSheet(damaged, w, day);
    const card = addSheetRow(damaged, w, sheetId, 'csPublicContacts', {
      contactId: person, label: 'QA Member', phone: 'SENTINEL-BAD-BASIS-PHONE', email: '',
    });
    editCallSheet(damaged, w, [['csPublicContacts', card, 'approved', true]]);
    // Persist a malformed approval.basis and a malformed supersedes op directly into storage
    damaged.getMap('csPublicContacts').set(tupleKey([card, 'approval', crypto.randomUUID()]), {
      v: { label: 'QA Member', phone: 'SENTINEL-BAD-BASIS-PHONE', email: '', basis: ['bad', null, null] },
      t: 500, writer: 'corrupt',
    });
    damaged.getMap('ctPeople').set(tupleKey([person, 'displayName', crypto.randomUUID()]), {
      v: 'CORRUPT-NAME', t: 500, writer: 'corrupt', supersedes: 'bad-supersedes',
    });
    saveState(docName, damaged);

    // Graph omits private sentinels and skips corrupt op
    const graph = build({ project: damaged, base: { nodes: [], edges: [] }, documents: [], characters: [], locations: [] });
    expect(JSON.stringify(graph)).toContain('QA Member');
    expect(JSON.stringify(graph)).not.toMatch(/SECRET-PHONE|secret-mail|SECRET-NOTES|SECRET-CO|CORRUPT-NAME/);

    // Contacts CSV & PDF survive (archive rejects 422 because invalid ops exist)
    expect(await (await req(endpoint + 'csv', 'viewer')).text()).toContain('QA Member');
    const cPdf = await req(endpoint + 'pdf', 'viewer');
    expect(cPdf.status).toBe(200);
    expect(Buffer.from(await cPdf.arrayBuffer()).subarray(0, 5).toString()).toBe('%PDF-');
    expect((await req(endpoint + 'archive', 'viewer')).status).toBe(422);

    // Publish call sheet & create general public link: malformed approval.basis must fail closed
    const sheet = projectCallSheets(damaged).sheets.find(s => s.id === sheetId)!;
    expect(sheet.publicContacts[0].approved).toBe(false);
    const pubRes = await req('/api/projects/' + project + '/callsheets/' + sheetId + '/publish', 'owner', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: crypto.randomUUID(), draftHash: await draftDigest(sheet), dayHash: daySource(day).sourceHash, acknowledge: true }),
    });
    expect(pubRes.status).toBe(200);
    const { release } = await pubRes.json() as { release: { id: string } };
    const grantRes = await req('/api/projects/' + project + '/callsheets/releases/' + release.id + '/grants', 'owner', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ recipientId: null }),
    });
    expect(grantRes.status).toBe(200);
    const { grant } = await grantRes.json() as { grant: { url: string } };
    const token = grant.url.split('/').at(-1)!;

    const pubJson = await app.request('/api/public/callsheets/' + token + '/view');
    expect(pubJson.status).toBe(200);
    const body = await pubJson.json() as { data: { contacts: unknown[] } };
    expect(body.data.contacts).toEqual([]);
    expect(JSON.stringify(body)).not.toMatch(/SENTINEL-BAD-BASIS-PHONE|SECRET-PHONE|secret-mail|SECRET-NOTES|SECRET-CO/);

    const pubPdf = await app.request('/api/public/callsheets/' + token + '/pdf');
    expect(pubPdf.status).toBe(200);
    expect(Buffer.from(await pubPdf.arrayBuffer()).subarray(0, 5).toString()).toBe('%PDF-');
  } finally {
    damaged.destroy();
  }
});
