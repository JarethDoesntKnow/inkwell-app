import * as Y from 'yjs';
import sharp from 'sharp';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { addMoodCard, createMoodBoard, updateMoodFields } from '@inkwell/shared/modules/moodboards';
import { positionBetween, readRegisters, writeFields } from '@inkwell/shared/modules/shot-list';

const dataDir = vi.hoisted(() => {
  process.env.DB_FILE = ':memory:';
  return process.env.DATA_DIR = process.env.HOME + '/.cache/inkwell-qa/tmp/qa7r1b-vitest-' + process.pid;
});
const { app } = await import('../src/index.js');
const { db } = await import('../src/db.js');
const { createSession } = await import('../src/auth.js');
const { saveState } = await import('../src/collab.js');
const { gcUnreferencedMedia } = await import('../src/modules/production-media/index.js');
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

function privacy(response: Response) {
  for (const [key, expected] of Object.entries({
    'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
    'X-Robots-Tag': 'noindex', 'X-Content-Type-Options': 'nosniff',
  })) expect(response.headers.get(key)).toContain(expected);
}

test.each(['revoked', 'expired', 'board-deleted', 'project-deleted'])('%s data and image match the unknown-grant response', async state => {
  const f = await fixture();
  try {
    const grant = await f.publish();
    const suffixes = ['/view', '/media/' + f.assetId];
    const variants = (base: string, suffix: string) => [base + suffix, base + suffix + '/', base.replace('/moodboards/', '//moodboards//') + '/' + suffix];
    for (const suffix of suffixes) {
      for (const path of variants(grant.api, suffix)) {
        const live = await request(path);
        expect(live.status).toBe(200);
        privacy(live);
      }
    }
    switch (state) {
      case 'revoked':
        expect((await request(f.root + '/moodboards/grants/' + grant.grantId, 'DELETE', 'owner')).status).toBe(200);
        break;
      case 'expired':
        db.prepare('UPDATE mood_board_grants SET expires_at = ? WHERE id = ?').run(Date.now() - 1000, grant.grantId);
        break;
      case 'board-deleted':
        updateMoodFields(f.doc, f.replica, 'mbBoards', f.board, { exists: false });
        f.persist();
        break;
      case 'project-deleted':
        expect((await request(f.root, 'DELETE', 'owner')).status).toBe(200);
        break;
    }
    const unknown = await request('/api/public/moodboards/' + 'a'.repeat(43) + '/view');
    expect(unknown.status).toBe(404);
    const message = await unknown.text();
    for (const suffix of suffixes) {
      for (const path of variants(grant.api, suffix)) {
        const denied = await request(path);
        expect(denied.status).toBe(404);
        expect(await denied.text()).toBe(message);
        privacy(denied);
      }
    }
  } finally { f.doc.destroy(); }
});

test('a grant from another project cannot retrieve a known image ID', async () => {
  const a = await fixture(), b = await fixture('other');
  try {
    const grant = await b.publish();
    expect(a.assetId).not.toBe(b.assetId);
    expect((await request(grant.api + '/media/' + b.assetId)).status).toBe(200);
    const foreign = await request(grant.api + '/media/' + a.assetId);
    expect(foreign.status).toBe(404);
    privacy(foreign);
    expect((await request(b.root + '/production-media/' + a.assetId, 'GET', 'other')).status).toBe(404);
  } finally { a.doc.destroy(); b.doc.destroy(); }
});

test('a signed-in non-member cannot distinguish known and unknown production images', async () => {
  const f = await fixture();
  try {
    const path = f.root + '/production-media/';
    expect((await request(path + f.assetId, 'GET', 'owner')).status).toBe(200);
    // builder: The project access check returns 403 before any asset lookup.
    const denied = await request(path + f.assetId, 'GET', 'other');
    const unknown = await request(path + crypto.randomUUID(), 'GET', 'other');
    expect(denied.status).toBe(403);
    expect(unknown.status).toBe(403);
    expect(denied.headers.get('Content-Type')).toContain('application/json');
    expect(await denied.text()).toBe(await unknown.text());
  } finally { f.doc.destroy(); }
});

test('publication rejects a stale preview basis after an A to B to A edit', async () => {
  const f = await fixture();
  try {
    updateMoodFields(f.doc, f.replica, 'mbBoards', f.board, { name: 'Unreviewed B' });
    f.persist();
    expect((await request(f.url + '/releases', 'POST', 'owner', f.body)).status).toBe(409);
    updateMoodFields(f.doc, f.replica, 'mbBoards', f.board, { name: 'Reviewed A' });
    f.persist();
    expect((await request(f.url + '/releases', 'POST', 'owner', f.body)).status).toBe(409);
  } finally { f.doc.destroy(); }
});

test('a selected unattached card blocks publish until excluded from a new preview', async () => {
  const f = await fixture();
  try {
    const pending = addMoodCard(f.doc, f.replica, f.board, 'image', 'Unattached reference');
    updateMoodFields(f.doc, f.replica, 'mbCards', pending, { decorative: true });
    f.persist();
    const cards = [f.card, pending];
    const preview = await request(f.url + '/export/preview?' + new URLSearchParams({ cards: JSON.stringify(cards) }), 'GET', 'owner');
    expect(preview.status).toBe(200);
    const { basis } = await preview.json() as { basis: string };
    const denied = await request(f.url + '/releases', 'POST', 'owner', JSON.stringify({ cards, basis, rights: true, targets: false }));
    expect(denied.status).toBe(422);
    expect(await denied.text()).toContain('Unattached reference');
    await f.publish();
  } finally { f.doc.destroy(); }
});

test.each(['archive', 'publish', 'upload-project', 'upload-script', 'revoke'])('%s honors viewer downgrade at the write boundary', async action => {
  const f = await fixture();
  try {
    const member = db.prepare("INSERT OR REPLACE INTO project_members(project_id,user_id,role,added_at) VALUES (?, 'member', ?,1)");
    member.run(f.id, 'editor');
    const grant = await f.publish();
    const archive = await request(f.root + '/moodboards/archive', 'GET', 'owner');
    expect(archive.status).toBe(200);
    const form = await uploadForm();
    if (action === 'upload-script') {
      db.prepare("INSERT INTO documents(id,project_id,kind,name,sort,created_at,updated_at) VALUES ('role-script',?,'script','Script',1,1,1)").run(f.id);
      form.delete('scope');
      form.set('docId', 'role-script');
    }

    const route = action === 'archive' ? f.root + '/moodboards/archive'
      : action === 'publish' ? f.url + '/releases'
      : action === 'revoke' ? f.root + '/moodboards/grants/' + grant.grantId
      : f.root + '/production-media';
    const body = action === 'archive' ? await archive.arrayBuffer() : action === 'publish' ? f.body
      : action === 'revoke' ? undefined : form;
    if (action === 'archive') db.prepare("UPDATE projects SET owner_id = 'member' WHERE id = ?").run(f.id);
    function downgrade() {
      db.prepare("UPDATE projects SET owner_id = 'owner' WHERE id = ?").run(f.id);
      member.run(f.id, 'viewer');
    }
    const req = new Request('http://localhost' + route, {
      method: action === 'revoke' ? 'DELETE' : 'POST', headers: { Cookie: cookies.get('member')! }, body,
    });
    let read = false;
    const stream = req.body;
    if (stream) {
      const reader = stream.getReader();
      Object.defineProperty(req, 'body', { value: new ReadableStream({
        async pull(controller) {
          const chunk = await reader.read();
          if (!read) {
            read = true;
            downgrade();
          }
          if (chunk.done) controller.close();
          else controller.enqueue(chunk.value);
        },
      }, { highWaterMark: 0 }) });
    } else downgrade();
    const response = await app.request(req);
    expect(read).toBe(Boolean(stream));
    expect(response.status).toBe(403);
    expect((await request(grant.api + '/view')).status).toBe(200);
    expect(db.prepare('SELECT id FROM mood_board_releases WHERE project_id = ?').all(f.id)).toHaveLength(1);
    expect(db.prepare('SELECT id FROM production_media WHERE project_id = ?').all(f.id)).toHaveLength(1);
  } finally { f.doc.destroy(); }
});

test('manual cleanup retains a Shot List-only attachment', async () => {
  const f = await fixture();
  try {
    const shotOnly = new Y.Doc();
    try {
      const scriptId = crypto.randomUUID();
      db.prepare("INSERT INTO documents(id,project_id,kind,name,sort,created_at,updated_at) VALUES (?,?,'script','Script',1,1,1)").run(scriptId, f.id);
      writeFields(shotOnly, scriptId, [
        ['shotImageFields', 'attachment', 'exists', true],
        ['shotImageFields', 'attachment', 'shotId', 'shot'],
        ['shotImageFields', 'attachment', 'assetId', f.assetId],
        ['shotImageFields', 'attachment', 'position', positionBetween(null, null)],
      ]);
      const shotImages = readRegisters(shotOnly, scriptId).data.get('shotImageFields');
      expect(shotImages?.get('attachment')?.get('assetId')).toBe(f.assetId);
      saveState(f.name, shotOnly);
      db.prepare('UPDATE production_media SET created_at = 1 WHERE project_id = ?').run(f.id);
      expect(gcUnreferencedMedia(db, f.id, shotOnly)).not.toContain(f.assetId);
    } finally { shotOnly.destroy(); }
  } finally { f.doc.destroy(); }
});
