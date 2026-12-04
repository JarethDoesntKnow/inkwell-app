import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { tupleKey } from '@inkwell/shared/kernel';
import { addContactRecord, contactText, projectContacts } from '@inkwell/shared/modules/contacts';
import { addSheetRow, createCallSheet, projectCallSheets, publicCallSheet } from '@inkwell/shared/modules/call-sheets';
import { createSchedule, createShootDay, projectSchedule } from '@inkwell/shared/modules/shooting-schedule';
import { build } from '../../web/src/modules/contacts/graph.js';

vi.hoisted(() => { process.env.DB_FILE = ':memory:'; });
const { app } = await import('../src/index.js');
const { db } = await import('../src/db.js');
const { createSession } = await import('../src/auth.js');
const { generationFor, saveState } = await import('../src/collab.js');

const project = 'qa6r1b-project';
const name = 'project:' + project;
const endpoint = '/api/projects/' + project + '/contacts/';
const headers = new Map<string, { Cookie: string }>();
const doc = new Y.Doc();
const replica = { writer: 'qa6r1b', clock: 0 };
const person = addContactRecord(doc, replica, 'ctPeople', {
  displayName: '=QANAME', workPhone: '+QAPHONE', workEmail: '@QAMAIL',
});
const department = addContactRecord(doc, replica, 'ctDepartments', { name: '-QADEPT' });
addContactRecord(doc, replica, 'ctCrew', { personId: person, departmentId: department, job: '  ＝QAJOB' });
doc.getText(contactText(person)).insert(0, 'QANOTES');

const request = (format: string, user: string, data?: unknown) => app.request(endpoint + format, {
  headers: headers.get(user),
  ...(data === undefined ? {} : { method: 'POST', body: JSON.stringify(data) }),
});

beforeAll(() => {
  const insert = db.prepare('INSERT INTO users(id,email,name,password_hash,is_admin,created_at) VALUES (?,?,?,?,0,1)');
  for (const id of ['owner', 'viewer', 'editor', 'outsider']) {
    insert.run(id, id + '@example.test', id, 'unused');
    headers.set(id, { Cookie: 'inkwell_session=' + createSession(id) });
  }
  db.prepare('INSERT INTO projects(id,name,owner_id,created_at,updated_at) VALUES (?,?,?,1,1)').run(project, project, 'owner');
  const member = db.prepare('INSERT INTO project_members(project_id,user_id,role,added_at) VALUES (?,?,?,1)');
  member.run(project, 'viewer', 'viewer');
  member.run(project, 'editor', 'editor');
  member.run(project, 'owner', 'viewer');
  saveState(name, doc);
});

afterAll(() => { doc.destroy(); db.close(); });

test('CT6–CT8: all exports are member-only; CSV neutralizes formulas in each column; only the owner can restore', async () => {
  for (const format of ['archive', 'csv', 'pdf']) {
    expect((await request(format, 'guest')).status).toBe(401);
    expect((await request(format, 'outsider')).status).toBe(403);
    const response = await request(format, 'viewer');
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  }
  const csv = await (await request('csv', 'viewer')).text();
  expect(csv).toBe("Name,Assignments,Departments\r\n'=QANAME,'  ＝QAJOB,'-QADEPT\r\n");
  const optedIn = await (await request('csv?phone=true&email=true', 'viewer')).text();
  expect(optedIn).toBe("Name,Assignments,Departments,Work phone,Work email\r\n'=QANAME,'  ＝QAJOB,'-QADEPT,'+QAPHONE,'@QAMAIL\r\n");
  const archive = await (await request('archive', 'viewer')).json();
  expect(JSON.stringify(archive)).toContain('QANOTES');
  for (const actor of ['viewer', 'editor', 'outsider']) {
    expect((await request('archive', actor, archive)).status).toBe(403);
  }
});

test('CT12: an authorized archive request loses its write permission while reading the stream', async () => {
  const original = await (await request('archive', 'owner')).json();
  const replacement = structuredClone(original);
  replacement.contacts.rows = [];
  const generation = generationFor(name);
  const owner = db.prepare('UPDATE projects SET owner_id = ? WHERE id = ?');
  let started!: () => void;
  const reading = new Promise<void>(resolve => { started = resolve; });
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(controller) { stream = controller; } });
  const raw = new Request('http://localhost' + endpoint + 'archive', {
    method: 'POST', headers: headers.get('owner'), body, duplex: 'half',
  } as RequestInit);
  const originalReader = body.getReader.bind(body);
  Object.defineProperty(body, 'getReader', { value() { started(); return originalReader(); } });
  const pending = app.request(raw);
  try {
    expect(await Promise.race([reading.then(() => 'reading'), pending.then(result => result.status)])).toBe('reading');
    owner.run('editor', project);
    stream.enqueue(new TextEncoder().encode(JSON.stringify(replacement)));
    stream.close();
    expect((await pending).status).toBe(403);
    expect(generationFor(name)).toBe(generation);
    expect(await (await request('archive', 'viewer')).json()).toEqual(original);
  } finally { owner.run('owner', project); }
});

test('CT10: persisted malformed operations are ignored by graph, call sheets and presentation exports', async () => {
  const persisted = new Y.Doc();
  try {
    Y.applyUpdate(persisted, Y.encodeStateAsUpdate(doc));
    persisted.getMap('ctPeople').set(tupleKey([person, 'displayName', 'bad-name']), { v: ['BROKEN'], t: 50, writer: 'test' });
    persisted.getMap('ctCrew').set('bad-key', null);
    persisted.getMap('characters').set('broken', { id: {}, name: [] });
    persisted.getText(contactText(person)).insertEmbed(0, { type: 'invalid-notes-embed' });
    const schedule = createSchedule(persisted, replica, 'QA production', []);
    createShootDay(persisted, replica, schedule, 'QA stage', 'America/Toronto', undefined,
      { date: '2026-11-29', generalCall: { minute: 420, dayOffset: 0, fold: null } });
    const sheet = createCallSheet(persisted, replica, projectSchedule(persisted).days[0]);
    const recipient = addSheetRow(persisted, replica, sheet, 'csRecipients', { contactId: person, displayName: 'QA crew member' });
    persisted.getMap('csRecipients').set(tupleKey([recipient, 'displayName', 'bad-name']), { v: ['BROKEN'], t: 99, writer: 'test' });
    saveState(name, persisted);
    const directory = projectContacts(persisted);
    expect(directory.byPerson.get(person)?.displayName).toBe('=QANAME');
    expect(directory.invalid).toBeGreaterThan(0);
    const graph = build({ project: persisted, base: { nodes: [], edges: [] }, documents: [], characters: [], locations: [] });
    expect(graph.nodes).toEqual(expect.arrayContaining([expect.objectContaining({ label: '=QANAME' })]));
    expect(JSON.stringify(graph)).not.toMatch(/QAPHONE|QAMAIL|QANOTES|BROKEN/);
    expect(await (await request('csv', 'viewer')).text()).toContain('QANAME');
    const pdf = await request('pdf', 'viewer');
    expect(pdf.status).toBe(200);
    expect(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString()).toBe('%PDF-');
    expect((await request('archive', 'viewer')).status).toBe(422);
    const callSheet = projectCallSheets(persisted).sheets.find(entry => entry.id === sheet)!;
    expect(callSheet.recipients[0]).toMatchObject({ contactId: person, displayName: 'QA crew member' });
    expect(JSON.stringify(publicCallSheet(callSheet, null, recipient))).not.toMatch(/QAPHONE|QAMAIL|QANOTES|BROKEN/);
    const sheetPdf = await app.request('/api/projects/' + project + '/callsheets/' + sheet + '/export/pdf',
      { headers: headers.get('viewer') });
    expect(sheetPdf.status).toBe(200);
    expect(Buffer.from(await sheetPdf.arrayBuffer()).subarray(0, 5).toString()).toBe('%PDF-');
  } finally { saveState(name, doc); persisted.destroy(); }
});
