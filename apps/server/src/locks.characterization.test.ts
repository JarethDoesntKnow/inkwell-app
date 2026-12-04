import { expect, test, vi } from 'vitest';
import { Hono } from 'hono';
import * as Y from 'yjs';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { replaceScriptInYdoc } from '@inkwell/shared/kernel';
import type { Env } from './auth.js';

vi.hoisted(() => { process.env.DB_FILE = ':memory:'; });
const { db } = await import('./db.js');
const { projectRoutes } = await import('./routes/projects.js');

test('server lock invariants hold without the web locking UI', async () => {
  const pid = 'lock-project';
  const did = 'lock-doc';
  const users = { owner: 'lock-owner', alice: 'lock-alice', bob: 'lock-bob' };
  const insertUser = db.prepare('INSERT INTO users(id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)');
  for (const id of Object.values(users)) insertUser.run(id, `${id}@example.test`, id, 'unused', 1);
  db.prepare('INSERT INTO projects(id, name, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(pid, 'Locks', users.owner, 1, 1);
  const member = db.prepare('INSERT INTO project_members(project_id, user_id, role, added_at) VALUES (?, ?, ?, ?)');
  member.run(pid, users.alice, 'editor', 1);
  member.run(pid, users.bob, 'editor', 1);
  db.prepare('INSERT INTO documents(id, project_id, kind, name, sort, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(did, pid, 'script', 'Script', 1, 1, 1);

  const lines = (y: Y.Doc) => y.getXmlFragment('prosemirror').toArray() as Y.XmlElement[];
  const setText = (line: Y.XmlElement, value: string) => {
    const text = line.get(0) as Y.XmlText;
    text.delete(0, text.length);
    text.insert(0, value);
  };
  const current = new Y.Doc();
  replaceScriptInYdoc(current, parseFountain('INT. ROOM - DAY\n\nLocked words.\n\nOpen words.\n'));
  const earlier = new Y.Doc();
  Y.applyUpdate(earlier, Y.encodeStateAsUpdate(current));
  setText(lines(earlier)[1], 'Earlier locked.');
  setText(lines(earlier)[2], 'Earlier open.');
  const lockedId = lines(current)[1].getAttribute('id') as string;
  lines(current)[1].setAttribute('lockedBy', users.alice);
  db.prepare('INSERT INTO ydocs(name, state, updated_at) VALUES (?, ?, ?)').run(`doc:${did}`, Buffer.from(Y.encodeStateAsUpdate(current)), 1);
  db.prepare('INSERT INTO snapshots(id, doc_id, name, kind, user_id, created_at, upto, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run('lock-snap', did, 'Earlier', 'manual', users.owner, 1, 0, Buffer.from(Y.encodeStateAsUpdate(earlier)));

  const app = (userId: string) => {
    const router = new Hono<Env>();
    router.use('*', async (c, next) => {
      c.set('user', db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as Env['Variables']['user']);
      await next();
    });
    router.route('/api', projectRoutes);
    return router;
  };
  const post = (userId: string, path: string, body: unknown) => app(userId).request(`/api/docs/${did}/${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const live = async () => {
    const r = await (await app(users.owner).request(`/api/docs/${did}/version/live`)).json() as { script: { blocks: { id: string; lockedBy?: string; runs: { text: string }[] }[] } };
    return r.script.blocks.map((b) => ({ id: b.id, lockedBy: b.lockedBy, text: b.runs.map((run) => run.text).join('') }));
  };

  // a server-side rewrite by another editor keeps the locked line and its holder
  expect((await post(users.bob, 'restore', { ref: 's' + 'lock-snap' })).status).toBe(200);
  const restored = await live();
  expect(restored[1]).toMatchObject({ id: lockedId, lockedBy: users.alice, text: 'Locked words.' });
  expect(restored[2].text).toBe('Earlier open.');

  // orphan release: owner/admin only, and only once the holder can no longer edit
  expect((await post(users.bob, 'release-orphan-lock', { lineId: lockedId })).status).toBe(403);
  expect((await post(users.owner, 'release-orphan-lock', { lineId: lockedId })).status).toBe(409);
  db.prepare('DELETE FROM project_members WHERE project_id = ? AND user_id = ?').run(pid, users.alice);
  expect((await post(users.owner, 'release-orphan-lock', { lineId: lockedId })).status).toBe(200);
  const released = await live();
  expect(released[1].lockedBy).toBeUndefined();
  expect(released[1].text).toBe('Locked words.');
});
