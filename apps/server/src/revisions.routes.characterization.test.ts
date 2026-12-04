import { expect, test, vi } from 'vitest';
import { Hono } from 'hono';
import * as Y from 'yjs';
import { replaceScriptInYdoc, ydocToScript } from '@inkwell/shared/kernel';
import { allLines, lineText } from '@inkwell/shared/kernel';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import type { Env } from './auth.js';

vi.hoisted(() => { process.env.DB_FILE = ':memory:'; });
const { db } = await import('./db.js');
const { projectRoutes } = await import('./routes/projects.js');

test('only owners and revision admins can check or apply revision decisions', async () => {
  const pid = 'rev-project';
  const did = 'rev-doc';
  const users = { owner: 'rev-owner', admin: 'rev-admin', editor: 'rev-editor', viewer: 'rev-viewer', outsider: 'rev-outsider' };
  const insertUser = db.prepare('INSERT INTO users(id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)');
  for (const id of Object.values(users)) insertUser.run(id, `${id}@example.test`, id, 'unused', 1);
  db.prepare('INSERT INTO projects(id, name, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(pid, 'Revisions', users.owner, 1, 1);
  const member = db.prepare('INSERT INTO project_members(project_id, user_id, role, added_at, revision_admin) VALUES (?, ?, ?, ?, ?)');
  member.run(pid, users.admin, 'editor', 1, 1);
  member.run(pid, users.editor, 'editor', 1, 0);
  member.run(pid, users.viewer, 'viewer', 1, 1);
  db.prepare('INSERT INTO documents(id, project_id, kind, name, sort, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(did, pid, 'script', 'Script', 1, 1, 1);
  const y = new Y.Doc();
  const script = parseFountain('INT. ROOM - DAY\n\nKept words.\n');
  const action = script.blocks[1] as { runs: { text: string; rev?: string }[] };
  action.runs.push({ text: ' Added words.', rev: 'r1' });
  replaceScriptInYdoc(y, script);
  db.prepare('INSERT INTO ydocs(name, state, updated_at) VALUES (?, ?, ?)').run(`doc:${did}`, Buffer.from(Y.encodeStateAsUpdate(y)), 1);

  const app = (userId: string) => {
    const router = new Hono<Env>();
    router.use('*', async (c, next) => {
      c.set('user', db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as Env['Variables']['user']);
      await next();
    });
    router.route('/api', projectRoutes);
    return router;
  };
  const canDecide = (userId: string) => app(userId).request(`/api/docs/${did}/revisions/can-decide`);
  const decide = (userId: string) => app(userId).request(`/api/docs/${did}/revisions/decide`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'reject' }),
  });

  expect((await canDecide(users.owner)).status).toBe(200);
  expect((await canDecide(users.admin)).status).toBe(200);
  expect((await canDecide(users.editor)).status).toBe(403);
  expect((await canDecide(users.viewer)).status).toBe(403);
  expect((await canDecide(users.outsider)).status).toBe(403);
  for (const denied of [users.editor, users.viewer]) expect((await decide(denied)).status).toBe(403);
  expect((await decide(users.outsider)).status).toBe(403);

  const text = async () => {
    const live = await (await app(users.owner).request(`/api/docs/${did}/version/live`)).json() as { script: ReturnType<typeof ydocToScript> };
    return [...allLines(live.script)].map((l) => lineText(l));
  };
  expect(await text()).toContain('Kept words. Added words.');
  const ok = await decide(users.admin);
  expect(ok.status).toBe(200);
  expect(await ok.json()).toEqual({ ok: true, changes: 1 });
  expect(await text()).toContain('Kept words.');
  expect(await text()).not.toContain('Kept words. Added words.');
});
