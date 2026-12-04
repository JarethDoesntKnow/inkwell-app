import { expect, test, vi } from 'vitest';
import { Hono } from 'hono';
import * as Y from 'yjs';
import type { Env } from './auth.js';

vi.hoisted(() => { process.env.DB_FILE = ':memory:'; });
const { db } = await import('./db.js');
const { loadState, logUpdate, replayUpdates: stateAt } = await import('./kernel/sync/updates.js');
const { saveState } = await import('./collab.js');
const { projectRoutes } = await import('./routes/projects.js');

test('durable updates replay at the checkpoint boundary and after checkpoint or snapshot deletion', async () => {
  const name = 'doc:checkpoint-boundary';
  const doc = new Y.Doc({ gc: false });
  doc.on('update', (update) => logUpdate(name, update, 'checkpoint-user'));
  const text = doc.getText('md');
  for (let i = 0; i < 201; i++) text.insert(text.length, 'x');
  await Promise.resolve();

  const boundary = db.prepare('SELECT upto FROM checkpoints WHERE name = ?').all(name);
  expect(boundary).toEqual([{ upto: 200 }]);
  for (const upto of [199, 200, 201]) expect(stateAt(name, upto).getText('md').length).toBe(upto);
  const saved = stateAt(name, 199);
  saveState(name, saved);
  const current = () => {
    const copy = new Y.Doc();
    Y.applyUpdate(copy, loadState(name)!);
    return copy.getText('md').length;
  };
  expect(current()).toBe(199);
  db.prepare('DELETE FROM ydocs WHERE name = ?').run(name);
  db.prepare('DELETE FROM checkpoints WHERE name = ?').run(name);
  expect(current()).toBe(201);
  expect(stateAt(name, 200).getText('md').length).toBe(200);
});

test('history groups edits across actors and preserves system and missing-user attribution', async () => {
  const uid = 'history-user';
  const pid = 'history-project';
  const did = 'history-doc';
  db.prepare('INSERT INTO users(id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)').run(uid, 'history@example.test', 'History editor', 'unused', 1);
  db.prepare('INSERT INTO projects(id, name, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(pid, 'History project', uid, 1, 1);
  db.prepare('INSERT INTO documents(id, project_id, kind, name, sort, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(did, pid, 'notes', 'Notes', 1, 1, 1);
  const insert = db.prepare('INSERT INTO doc_updates(name, ts, user_id, update_data) VALUES (?, ?, ?, ?)');
  const fixtures = [{ ts: 1000, userId: uid }, { ts: 1500, userId: null }, { ts: 2000, userId: 'removed-user' }, { ts: 92_000, userId: uid }];
  const ids = fixtures.map(({ ts, userId }) => Number(insert.run(`doc:${did}`, ts, userId, Buffer.from(Y.encodeStateAsUpdate(new Y.Doc()))).lastInsertRowid));
  const app = new Hono<Env>();
  app.use('*', async (c, next) => {
    c.set('user', db.prepare('SELECT * FROM users WHERE id = ?').get(uid) as Env['Variables']['user']);
    await next();
  });
  app.route('/api', projectRoutes);

  const base = `/api/docs/${did}/history`;
  const latest = await (await app.request(`${base}?limit=1`)).json();
  expect(latest).toMatchObject({ hasMore: true, totalEdits: 4, sessions: [{ from: ids[3], to: ids[3], count: 1 }] });
  const older = await (await app.request(`${base}?limit=1&before=${ids[3]}`)).json();
  expect(older).toMatchObject({
    hasMore: false,
    sessions: [{ from: ids[0], to: ids[2], count: 3, users: [{ id: uid, name: 'History editor' }, { id: 'removed-user', name: 'Unknown' }] }],
  });
  const range = await (await app.request(`${base}/steps?from=${ids[0]}&to=${ids[2]}`)).json();
  expect(range.steps).toEqual(fixtures.slice(0, 3).map((fixture, index) => ({ id: ids[index], ...fixture })));
});
