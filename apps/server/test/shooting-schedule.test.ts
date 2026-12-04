import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as Y from 'yjs';
import { replaceScriptInYdoc, tupleKey, type Replica } from '@inkwell/shared/kernel';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import {
  addScheduleBanner, addScheduleScene, createSchedule, createShootDay, editSchedule, projectSchedule, scheduleNoteRoot,
} from '@inkwell/shared/modules/shooting-schedule';
import { scheduleGuard } from '../src/modules/shooting-schedule/guard.js';
import type { ServerServices } from '../src/core/modules/api.js';

const local = (): Replica => ({ writer: crypto.randomUUID(), clock: 0 });
const script = parseFountain('INT. HOUSE - DAY\n\nPRIVATE SCRIPT BODY.\n\nMIA\nHello.');
function fixture(scriptId: string) {
  const doc = new Y.Doc(), writer = local();
  const source = new Map([[scriptId, { name: 'Coverage', script }]]);
  const schedule = createSchedule(doc, writer, 'Feature schedule', [scriptId]);
  const day = createShootDay(doc, writer, schedule, 'Stage A', 'UTC');
  const board = () => projectSchedule(doc, source).boards[0];
  const strip = addScheduleScene(doc, writer, board(), board().available[0], day, null);
  addScheduleBanner(doc, writer, board(), day, 'meal', 'Lunch');
  doc.getText(scheduleNoteRoot(strip)).insert(0, 'PRIVATE STRIP NOTE');
  return { doc, writer, schedule, day, strip };
}

describe('Shooting Schedule resulting-state guard', () => {
  const services = {
    db: { prepare: () => ({ get: (id: string, scope: string) => scope === 'project' && id === 'script-a' }) },
  } as unknown as ServerServices;
  const validate = (server: Y.Doc, client: Y.Doc, owners?: Parameters<ReturnType<typeof scheduleGuard>>[0]['owners']) => {
    const update = Y.encodeStateAsUpdate(client, Y.encodeStateVector(server));
    scheduleGuard(services)({ name: 'project:project', userId: 'editor', document: server, structs: Y.decodeUpdate(update).structs, update, owners });
    Y.applyUpdate(server, update);
  };
  test('accepts a complete same-update chain across every map and the note root', () => {
    const server = new Y.Doc(), { doc, strip } = fixture('script-a');
    try {
      const text = doc.getText(scheduleNoteRoot(strip));
      text.insert(0, 'First. ');
      text.insert(text.length, ' Last.');
      expect(() => validate(server, doc)).not.toThrow();
      expect(server.getText(scheduleNoteRoot(strip)).toString()).toBe('First. PRIVATE STRIP NOTE Last.');
    } finally { doc.destroy(); server.destroy(); }
  });
  test.each(['foreign-script', 'foreign-day', 'embed', 'wrong-root', 'unknown-note', 'oversized', 'invalid-field'] as const)(
    'rejects a same-update chain with %s', issue => {
      const server = new Y.Doc(), { doc, writer, schedule, day, strip } = fixture('script-a');
      try {
        if (issue === 'foreign-script') editSchedule(doc, writer, [['scStrips', strip, 'sceneRef', { docId: 'foreign', sceneId: '__proto__' }]]);
        if (issue === 'foreign-day') {
          const other = createSchedule(doc, writer, 'Other schedule', ['script-a']);
          const dest = createShootDay(doc, writer, other, 'B', 'UTC');
          editSchedule(doc, writer, [['scStrips', strip, 'placement', { parentId: dest, rank: 'a0' }]]);
        }
        if (issue === 'embed') doc.getText(scheduleNoteRoot(strip)).insertEmbed(1, { img: 'broken' });
        if (issue === 'wrong-root') doc.getMap(scheduleNoteRoot(day)).set('bad', true);
        if (issue === 'unknown-note') doc.getText(scheduleNoteRoot('missing')).insert(0, 'Bad');
        if (issue === 'oversized') doc.getText(scheduleNoteRoot(day)).insert(0, 'x'.repeat(1_048_577));
        if (issue === 'invalid-field') doc.getMap('scSchedules').set(tupleKey([schedule, 'constructor', crypto.randomUUID()]), { v: {}, t: 1, writer: writer.writer });
        expect(() => validate(server, doc)).toThrow();
        expect(projectSchedule(server).boards).toHaveLength(0);
      } finally { doc.destroy(); server.destroy(); }
    },
  );
  test('accepts individually valid fields in one update and flags a clock gap in projection', () => {
    const server = new Y.Doc(), { doc, writer, day } = fixture('script-a');
    try {
      editSchedule(doc, writer, [
        ['scDays', day, 'date', '2026-03-08'], ['scDays', day, 'timezone', 'America/Toronto'],
        ['scDays', day, 'generalCall', { minute: 150, dayOffset: 0, fold: null }],
      ]);
      validate(server, doc);
      expect(projectSchedule(server).days[0].callError).toContain('clock change gap');
    } finally { doc.destroy(); server.destroy(); }
  });
  test('undo cannot erase a register owned by another authenticated user', () => {
    const { doc, strip } = fixture('script-a');
    const server = new Y.Doc();
    try {
      validate(server, doc);
      const ownerClient = doc.clientID;
      const map = doc.getMap('scStrips');
      for (const key of map.keys()) if (key.startsWith('["' + strip + '",')) map.delete(key);
      expect(() => validate(server, doc, new Map([[ownerClient, { id: 'owner', name: 'Owner' }]]))).toThrow(/another session/);
    } finally { doc.destroy(); server.destroy(); }
  });
});

describe('Shooting Schedule authenticated exports and live share routes', () => {
  const temporary = mkdtempSync(join(tmpdir(), 'inkwell-schedule-'));
  let app: typeof import('../src/index.js')['app'];
  let db: typeof import('../src/db.js')['db'];
  let owner = '', viewer = '', outsider = '', projectId = '', otherProject = '', schedule = '', scriptId = '';
  const json = (body: unknown, cookie = owner) => ({
    method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(body),
  });
  beforeAll(async () => {
    vi.stubEnv('DATA_DIR', temporary);
    vi.stubEnv('DB_FILE', join(temporary, 'data.sqlite'));
    vi.stubEnv('BACKUP_ENABLED', '0');
    ({ app } = await import('../src/index.js'));
    ({ db } = await import('../src/db.js'));
    const { saveState } = await import('../src/collab.js');
    const sign = async (path: string, name: string) => {
      const response = await app.request(path, json({ name, email: name + '@schedule.test', password: 'password1234' }, ''));
      expect(response.ok).toBe(true);
      return { cookie: response.headers.get('set-cookie')!.split(';')[0], id: ((await response.json()) as { user: { id: string } }).user.id };
    };
    owner = (await sign('/api/setup', 'owner')).cookie;
    const member = await sign('/api/auth/signup', 'viewer');
    viewer = member.cookie;
    outsider = (await sign('/api/auth/signup', 'outsider')).cookie;
    const makeProject = async (name: string) => (await (await app.request('/api/projects', json({ name }))).json() as {
      project: { id: string; documents: { id: string; kind: string }[] };
    }).project;
    const project = await makeProject('Shoot');
    otherProject = (await makeProject('Separate project')).id;
    projectId = project.id;
    db.prepare('INSERT INTO project_members (project_id, user_id, role, added_at) VALUES (?, ?, ?, ?)').run(projectId, member.id, 'viewer', Date.now());
    scriptId = project.documents.find(row => row.kind === 'script')!.id;
    const scriptDoc = new Y.Doc();
    replaceScriptInYdoc(scriptDoc, script);
    saveState('doc:' + scriptId, scriptDoc);
    scriptDoc.destroy();
    const data = fixture(scriptId);
    schedule = data.schedule;
    saveState('project:' + projectId, data.doc);
    data.doc.destroy();
  });

  afterAll(() => { db?.close(); vi.unstubAllEnvs(); rmSync(temporary, { recursive: true, force: true }); });

  test('viewer can export the same ordered active rows; strangers and cross-project ids cannot', async () => {
    const url = `/api/projects/${projectId}/schedule/${schedule}/`;
    const csv = await app.request(url + 'csv', { headers: { Cookie: viewer } });
    expect(csv.status).toBe(200);
    const body = await csv.text();
    expect(body).toContain('INT. HOUSE - DAY');
    expect(body).toContain('Lunch');
    expect(body).not.toContain('PRIVATE');
    const summary = await app.request(url + 'summary.csv', { headers: { Cookie: viewer } });
    expect(await summary.text()).toContain('MIA');
    expect((await app.request(url + 'csv', { headers: { Cookie: outsider } })).status).toBe(403);
    expect((await app.request(url.replace(projectId, otherProject) + 'csv', { headers: { Cookie: owner } })).status).toBe(404);
  });

  test('production export routes reject malformed and repeated boolean flags', async () => {
    const schedulePath = `/api/projects/${projectId}/schedule/${schedule}/`;
    const scripts = `/api/docs/${scriptId}/`;
    for (const url of [
      schedulePath + 'csv?notes=maybe',
      schedulePath + 'summary.csv?notes=',
      schedulePath + 'pdf?inactive=maybe',
      schedulePath + 'preview?notes=true&notes=false',
      scripts + 'shot-list/csv?recovery=maybe',
      scripts + 'shot-list/pdf?recovery=true&recovery=false',
      scripts + 'storyboard/pdf?recovery=maybe',
      scripts + 'storyboard/pdf?placeholders=true&placeholders=false',
    ]) {
      expect((await app.request(url, { headers: { Cookie: viewer } })).status, url).toBe(400);
    }
  });

  test('only editors can create links, responses omit private data, and revoked resources return the same 404', async () => {
    const url = `/api/projects/${projectId}/share-links`;
    const entry = { kind: 'schedule', resourceId: schedule, label: 'Schedule link' };
    expect((await app.request(url, json(entry, viewer))).status).toBe(403);
    expect((await app.request(url.replace(projectId, otherProject), json(entry))).status).toBe(404);
    const created = await app.request(url, json(entry));
    expect(created.ok).toBe(true);
    const { link } = await created.json() as { link: { token: string } };
    const publicUrl = '/api/public/share/' + link.token;
    const publicResponse = await app.request(publicUrl);
    expect(publicResponse.status).toBe(200);
    const body = await publicResponse.text();
    expect(body).toContain('INT. HOUSE - DAY');
    expect(body).toContain('MIA');
    expect(body).not.toContain('PRIVATE');
    expect(body).not.toContain('characterId');
    await app.request(url + '/' + link.token, { method: 'DELETE', headers: { Cookie: owner } });
    const revoked = await app.request(publicUrl), unknown = await app.request('/api/public/share/' + 'x'.repeat(32));
    expect(revoked.status).toBe(404);
    expect(await revoked.text()).toBe(await unknown.text());
  });
});
