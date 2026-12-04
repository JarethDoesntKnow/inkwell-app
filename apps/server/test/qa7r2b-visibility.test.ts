import * as Y from 'yjs';
import sharp from 'sharp';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { addMoodCard, createMoodBoard, updateMoodFields } from '@inkwell/shared/modules/moodboards';
import { createCallSheet, daySource, draftDigest, editCallSheet, projectCallSheets } from '@inkwell/shared/modules/call-sheets';
import { createSchedule, createShootDay, editSchedule, projectSchedule } from '@inkwell/shared/modules/shooting-schedule';

const dataDir = vi.hoisted(() => {
  process.env.DB_FILE = ':memory:';
  return process.env.DATA_DIR = process.env.HOME + '/.cache/inkwell-qa/tmp/qa7r2b-vitest-' + process.pid;
});
const { app } = await import('../src/index.js');
const { db } = await import('../src/db.js');
const { createSession } = await import('../src/auth.js');
const { saveState } = await import('../src/collab.js');
const { rmSync } = await import('node:fs');

const cookies = new Map<string, string>();

beforeAll(() => {
  for (const id of ['owner', 'member', 'other']) {
    db.prepare('INSERT INTO users(id,email,name,password_hash,is_admin,created_at) VALUES (?,?,?,?,0,1)')
      .run(id, id + '@example.test', id, 'unused');
    cookies.set(id, 'inkwell_session=' + createSession(id));
  }
});

afterAll(() => {
  db.close();
  rmSync(dataDir, { recursive: true, force: true });
});

function request(path: string, method = 'GET', user?: string, body?: BodyInit) {
  return app.request(path, { method, headers: user ? { Cookie: cookies.get(user)! } : {}, body });
}

async function uploadForm() {
  const image = await sharp({ create: { width: 24, height: 16, channels: 3, background: 'purple' } }).png().toBuffer();
  const form = new FormData();
  form.set('scope', 'project');
  form.set('file', new File([new Uint8Array(image)], 'fixture.png', { type: 'image/png' }));
  return form;
}

async function fixture(owner = 'owner') {
  const id = crypto.randomUUID(), name = 'project:' + id;
  const root = '/api/projects/' + id;
  db.prepare('INSERT INTO projects(id,name,owner_id,created_at,updated_at) VALUES (?,?,?,1,1)').run(id, 'Board project', owner);
  const upload = await request(root + '/production-media', 'POST', owner, await uploadForm());
  expect(upload.status).toBe(201);
  const { assetId } = await upload.json() as { assetId: string };
  const doc = new Y.Doc(), replica = { writer: 'seed', clock: 0 };
  const board = createMoodBoard(doc, replica, 'Reviewed A');
  const card = addMoodCard(doc, replica, board, 'image', 'Visible image');
  updateMoodFields(doc, replica, 'mbCards', card, { assetId, decorative: true });
  const url = root + '/moodboards/' + board;
  const cards = [card];
  function persist() { saveState(name, doc); }
  persist();
  const preview = await request(url + '/export/preview?' + new URLSearchParams({ cards: JSON.stringify(cards) }), 'GET', owner);
  expect(preview.status).toBe(200);
  const { basis } = await preview.json() as { basis: string };
  const body = JSON.stringify({ cards, basis, targets: false, rights: true });
  async function publish() {
    const response = await request(url + '/releases', 'POST', owner, body);
    expect(response.status).toBe(201);
    const grant = await response.json() as { url: string; grantId: string };
    return { ...grant, api: '/api/public/moodboards/' + grant.url.split('/').at(-1) };
  }
  return { id, root, url, name, doc, replica, board, card, assetId, body, persist, publish };
}

const privacyHeaders = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-robots-tag': 'noindex, nofollow',
  'x-content-type-options': 'nosniff',
};

function checkHeaders(response: Response) {
  for (const [name, value] of Object.entries(privacyHeaders)) expect(response.headers.get(name)).toBe(value);
}

test('each public route gives one response across all its unavailable states', async () => {
  const f = await fixture();
  try {
    const schedule = createSchedule(f.doc, f.replica, 'qa7r2b schedule', []);
    const day = createShootDay(f.doc, f.replica, schedule, 'Stage', 'UTC', undefined, {
      date: '2027-05-10', generalCall: { minute: 390, dayOffset: 0, fold: null },
    });
    const source = projectSchedule(f.doc).days[0];
    const sheet = createCallSheet(f.doc, f.replica, source);
    f.persist();
    const mood = await f.publish();
    const sheets = f.root + '/callsheets';
    const published = await request(sheets + '/' + sheet + '/publish', 'POST', 'owner', JSON.stringify({
      key: crypto.randomUUID(), draftHash: await draftDigest(projectCallSheets(f.doc).sheets[0]),
      dayHash: daySource(source).sourceHash, acknowledge: true,
    }));
    expect(published.status, await published.clone().text()).toBe(200);
    const { release } = await published.json();
    const call = await request(sheets + '/releases/' + release.id + '/grants', 'POST', 'owner', JSON.stringify({ recipientId: null }));
    expect(call.status).toBe(200);
    const { grant } = await call.json();
    const links = f.root + '/share-links';
    const shared = await request(links, 'POST', 'owner', JSON.stringify({ kind: 'schedule', resourceId: schedule }));
    expect(shared.status).toBe(200);
    const { link } = await shared.json();
    const callApi = '/api/public/callsheets/' + grant.url.split('/').at(-1);
    const routes = [
      { name: 'Mood Board', api: mood.api, suffixes: ['/view', '/media/' + f.assetId] },
      { name: 'Call Sheet', api: callApi, suffixes: ['/view', '/pdf'] },
      { name: 'Schedule', api: '/api/public' + link.url, suffixes: [''] },
    ];
    for (const route of routes) {
      for (const suffix of route.suffixes) {
        const response = await request(route.api + suffix);
        expect(response.status, route.name + suffix).toBe(200);
        checkHeaders(response);
      }
    }

    async function unavailable(route: typeof routes[number]) {
      for (const suffix of route.suffixes) {
        const unknown = await request(route.api.replace(/[^/]+$/, 'x'.repeat(43)) + suffix);
        const malformed = await request(route.api.replace(/[^/]+$/, 'bad') + suffix);
        const actual = await request(route.api + suffix);
        for (const response of [unknown, malformed, actual]) {
          expect(response.status, route.name + suffix).toBe(404);
          checkHeaders(response);
        }
        expect([...actual.headers]).toEqual([...unknown.headers]);
        expect([...malformed.headers]).toEqual([...unknown.headers]);
        const body = await unknown.text();
        expect(await malformed.text()).toBe(body);
        expect(await actual.text()).toBe(body);
      }
    }

    async function available(route: typeof routes[number]) {
      for (const suffix of route.suffixes) {
        expect((await request(route.api + suffix)).status, route.name + suffix).toBe(200);
      }
    }

    const expiration = [
      db.prepare('UPDATE mood_board_grants SET expires_at = ? WHERE id = ?'),
      db.prepare('UPDATE call_sheet_grants SET expiresAt = ? WHERE id = ?'),
      db.prepare('UPDATE share_links SET expires_at = ? WHERE token = ?'),
    ];
    const identifiers = [mood.grantId, grant.id, link.token];
    for (const [i, route] of routes.entries()) {
      expiration[i].run(Date.now() - 1000, identifiers[i]);
      await unavailable(route);
      expiration[i].run(null, identifiers[i]);
      await available(route);
    }
    editCallSheet(f.doc, f.replica, [['csSheets', sheet, 'status', 'archived']]);
    f.persist();
    await unavailable(routes[1]);
    editCallSheet(f.doc, f.replica, [['csSheets', sheet, 'status', 'draft']]);
    f.persist();
    await available(routes[1]);
    editSchedule(f.doc, f.replica, [['scDays', day, 'exists', false]]);
    f.persist();
    await unavailable(routes[1]);
    editSchedule(f.doc, f.replica, [['scDays', day, 'exists', true]]);
    f.persist();
    await available(routes[1]);
    editSchedule(f.doc, f.replica, [['scSchedules', schedule, 'exists', false]]);
    f.persist();
    await unavailable(routes[1]);
    await unavailable(routes[2]);
    editSchedule(f.doc, f.replica, [['scSchedules', schedule, 'exists', true]]);
    updateMoodFields(f.doc, f.replica, 'mbBoards', f.board, { exists: false });
    f.persist();
    await unavailable(routes[0]);
    updateMoodFields(f.doc, f.replica, 'mbBoards', f.board, { exists: true });
    f.persist();

    for (const route of routes) await available(route);
    db.prepare('UPDATE projects SET deleted = 1 WHERE id = ?').run(f.id);
    for (const route of routes) await unavailable(route);
    db.prepare('UPDATE projects SET deleted = 0 WHERE id = ?').run(f.id);
    const revoke = [f.root + '/moodboards/grants/' + mood.grantId, sheets + '/grants/' + grant.id, links + '/' + link.token];
    for (const [i, route] of routes.entries()) {
      await available(route);
      expect((await request(revoke[i], 'DELETE', 'owner')).status).toBe(200);
      await unavailable(route);
    }
  } finally { f.doc.destroy(); }
});

test('viewer can open every member export but cannot write through any module endpoint', async () => {
  const f = await fixture();
  try {
    db.prepare("INSERT INTO project_members(project_id,user_id,role,added_at) VALUES (?, 'member', 'viewer', 1)").run(f.id);
    const grant = await f.publish();
    for (const path of [
      ...['preview', 'csv', 'pdf'].map(format => f.url + '/export/' + format),
      f.root + '/moodboards/archive', f.root + '/production-media/' + f.assetId,
    ]) {
      expect((await request(path, 'GET', 'member')).status, path).toBe(200);
      expect((await request(path, 'GET', 'other')).status, path).toBe(403);
    }
    const archive = await request(f.root + '/moodboards/archive', 'GET', 'owner');
    for (const [method, path, body] of [
      ['POST', f.root + '/moodboards/archive', await archive.arrayBuffer()],
      ['POST', f.url + '/releases', f.body],
      ['POST', f.root + '/production-media', await uploadForm()],
      ['GET', f.url + '/releases', undefined],
      ['DELETE', f.root + '/moodboards/grants/' + grant.grantId, undefined],
    ] as const) {
      expect((await request(path, method, 'member', body)).status, path).toBe(403);
    }
    expect((await request(grant.api + '/view')).status).toBe(200);
    expect(db.prepare('SELECT id FROM mood_board_releases WHERE project_id = ?').all(f.id)).toHaveLength(1);
    expect(db.prepare('SELECT id FROM production_media WHERE project_id = ?').all(f.id)).toHaveLength(1);
  } finally { f.doc.destroy(); }
});
