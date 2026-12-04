import { expect, test, vi } from 'vitest';
import { Hono } from 'hono';
import * as Y from 'yjs';
import type { Env } from './auth.js';

vi.hoisted(() => { process.env.DB_FILE = ':memory:'; });
const { db } = await import('./db.js');
const { projectRoutes } = await import('./routes/projects.js');

test('notes and mind-map restore keep their document identity and require editor access', async () => {
  const owner = 'restore-owner';
  const viewer = 'restore-viewer';
  const pid = 'restore-project';
  const insertUser = db.prepare('INSERT INTO users(id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)');
  for (const id of [owner, viewer]) insertUser.run(id, `${id}@example.test`, id, 'unused', 1);
  db.prepare('INSERT INTO projects(id, name, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(pid, 'Restore project', owner, 1, 1);
  db.prepare('INSERT INTO project_members(project_id, user_id, role, added_at) VALUES (?, ?, ?, ?)').run(pid, viewer, 'viewer', 1);

  const app = (userId: string) => {
    const router = new Hono<Env>();
    router.use('*', async (c, next) => {
      c.set('user', db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as Env['Variables']['user']);
      await next();
    });
    router.route('/api', projectRoutes);
    return router;
  };
  const ownerApp = app(owner);
  const viewerApp = app(viewer);
  const state = (kind: string, value: string, extra = false) => {
    const y = new Y.Doc();
    if (kind === 'notes') y.getText('md').insert(0, value);
    else {
      y.getMap('mind').set('title', value);
      if (extra) y.getMap('mind').set('later', true);
    }
    return Buffer.from(Y.encodeStateAsUpdate(y));
  };

  for (const kind of ['notes', 'mindmap']) {
    const did = `restore-${kind}`;
    db.prepare('INSERT INTO documents(id, project_id, kind, name, sort, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(did, pid, kind, kind, 1, 1, 1);
    db.prepare('INSERT INTO ydocs(name, state, updated_at) VALUES (?, ?, ?)').run(`doc:${did}`, state(kind, 'Current', true), 1);
    const sid = `snapshot-${kind}`;
    db.prepare('INSERT INTO snapshots(id, doc_id, name, kind, user_id, created_at, upto, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(sid, did, 'Then', 'manual', owner, 1, 0, state(kind, 'Earlier'));
    const base = `/api/docs/${did}`;
    const live = async () => (await ownerApp.request(`${base}/version/live`)).json();
    const before = await live();
    const restore = (router: Hono<Env>) => router.request(`${base}/restore`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ref: `s${sid}` }),
    });
    expect((await restore(viewerApp)).status).toBe(403);
    expect(await live()).toEqual(before);
    expect((await restore(ownerApp)).status).toBe(200);
    expect(await live()).toEqual(kind === 'notes' ? { markdown: 'Earlier' } : { mind: { title: 'Earlier' } });
  }
});
