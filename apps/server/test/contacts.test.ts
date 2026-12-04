import * as Y from 'yjs';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { tupleKey } from '@inkwell/shared/kernel';
import { addContactRecord, contactText, projectContacts } from '@inkwell/shared/modules/contacts';
import { contactsGuard } from '../src/modules/contacts/guard.js';

vi.hoisted(() => { process.env.DB_FILE = ':memory:'; });
const { app } = await import('../src/index.js');
const { createSession } = await import('../src/auth.js');
const { db } = await import('../src/db.js');
const { saveState, generationFor } = await import('../src/collab.js');
const endpoint = '/api/projects/production/contacts/';
const doc = new Y.Doc();
const replica = { writer: 'test', clock: 0 };
const person = addContactRecord(doc, replica, 'ctPeople', { displayName: '=Director', workPhone: '+123456', workEmail: 'PRIVATE-MAIL' });
doc.getText(contactText(person)).insert(0, 'PRIVATE-NOTES');
addContactRecord(doc, replica, 'ctCasting', { personId: person, characterId: 'missing', kind: 'voice', startDate: null, endDate: null });
const cookies = new Map<string, string>();
const get = (path: string, user = 'owner') => app.request(path, { headers: { Cookie: cookies.get(user) ?? '' } });
const post = (path: string, data: unknown, user = 'owner') => app.request(path, {
  method: 'POST', headers: { Cookie: cookies.get(user) ?? '', 'Content-Type': 'application/json' }, body: JSON.stringify(data),
});

beforeAll(() => {
  const user = db.prepare('INSERT INTO users(id,email,name,password_hash,is_admin,created_at) VALUES (?,?,?,?,0,1)');
  for (const id of ['owner', 'viewer', 'outsider']) {
    user.run(id, id + '@example.test', id, 'unused');
    cookies.set(id, 'inkwell_session=' + createSession(id));
  }
  db.prepare('INSERT INTO projects(id,name,owner_id,created_at,updated_at) VALUES (?,?,?,1,1)').run('production', 'Production', 'owner');
  db.prepare("INSERT INTO project_members(project_id,user_id,role,added_at) VALUES (?,?,'viewer',1)").run('production', 'viewer');
  saveState('project:production', doc);
});
afterAll(() => { doc.destroy(); db.close(); });

test('real member boundaries, explicit private CSV columns, and strict query options', async () => {
  expect((await get(endpoint + 'csv', 'nobody')).status).toBe(401);
  expect((await get(endpoint + 'csv', 'outsider')).status).toBe(403);
  expect((await get(endpoint + 'archive', 'outsider')).status).toBe(403);
  const response = await get(endpoint + 'csv', 'viewer');
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(await response.text()).toBe("Name,Assignments,Departments\r\n'=Director,Missing character,Cast\r\n");
  const privateCsv = await get(endpoint + 'csv?phone=true&email=true', 'viewer');
  expect(await privateCsv.text()).toContain("'+123456,PRIVATE-MAIL");
  for (const options of ['phone=true&phone=false', 'department=x&department=y', 'archived=maybe', 'phone', 'unknown=true']) {
    expect((await get(endpoint + 'csv?' + options)).status).toBe(400);
  }
  const pdf = await get(endpoint + 'pdf', 'viewer');
  expect(pdf.status).toBe(200);
  expect(await pdf.text()).toMatch(/^%PDF-/);
});

test('archives require owner writes and fail closed before replacing the document', async () => {
  const raw = await (await get(endpoint + 'archive', 'viewer')).json() as { projectId: string; contacts: { rows: unknown[] } };
  expect(JSON.stringify(raw)).toContain('PRIVATE-NOTES');
  expect((await post(endpoint + 'archive', raw, 'viewer')).status).toBe(403);
  expect((await post(endpoint + 'archive', { ...raw, projectId: 'other' })).status).toBe(422);
  expect((await post(endpoint + 'archive', { ...raw, contacts: { ...raw.contacts, rows: [null] } })).status).toBe(422);
  const generation = generationFor('project:production');
  const session = cookies.get('owner')!;
  const request = new Request('http://localhost' + endpoint + 'archive', { method: 'POST', headers: { Cookie: session }, body: '{}' });
  Object.defineProperty(request, 'body', { get() {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(session.slice('inkwell_session='.length));
    return new Response(JSON.stringify(raw)).body;
  } });
  expect((await app.request(request)).status).toBe(401);
  expect(generationFor('project:production')).toBe(generation);
  cookies.set('owner', 'inkwell_session=' + createSession('owner'));
  expect((await post(endpoint + 'archive', raw)).status).toBe(200);
  expect(generationFor('project:production')).not.toBe(generation);
  expect(await (await get(endpoint + 'archive')).json()).toEqual(raw);
});

test('the sync guard accepts missing targets and rejects malformed shapes and foreign operation deletion', () => {
  const live = new Y.Doc(), peer = new Y.Doc();
  const guard = contactsGuard();
  const actor = { id: 'owner', name: 'Owner' };
  const check = (update: Uint8Array, userId = actor.id) => guard({
    name: 'project:production', document: live, update, structs: Y.decodeUpdate(update).structs,
    userId, owners: new Map([[peer.clientID, actor]]),
  });
  const write = () => Y.encodeStateAsUpdate(peer, Y.encodeStateVector(live));
  try {
    addContactRecord(peer, { writer: 'owner', clock: 0 }, 'ctCasting',
      { personId: 'deleted', characterId: 'missing', kind: 'principal', startDate: null, endDate: null });
    expect(() => check(write())).not.toThrow();
    Y.applyUpdate(live, write());
    expect(projectContacts(live).casting[0].warnings).toEqual(['Missing person', 'Missing character']);
    const key = [...peer.getMap('ctCasting').keys()][0];
    peer.getMap('ctCasting').delete(key);
    expect(() => check(write(), 'another')).toThrow(/remove someone/);
    peer.getMap('ctPersonForwards').set(tupleKey(['x', 'y', crypto.randomUUID()]), { v: false, writer: 'w', t: 1 });
    expect(() => check(write())).toThrow(/Invalid Contacts field/);
  } finally { live.destroy(); peer.destroy(); }
});

test('contacts roots cannot be written to script documents', () => {
  const script = new Y.Doc(), patch = new Y.Doc();
  try {
    addContactRecord(patch, { writer: 'fixture', clock: 0 }, 'ctPeople', { displayName: 'wrong scope' });
    const update = Y.encodeStateAsUpdate(patch);
    expect(() => contactsGuard(false)({
      name: 'doc:script', document: script, update, structs: Y.decodeUpdate(update).structs, userId: 'owner',
    })).toThrow(/belong to the project/);
  } finally { script.destroy(); patch.destroy(); }
});
