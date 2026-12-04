import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { requireAdmin, requireUser, writeUser, type Env } from '../../auth.js';
import { db, getIntegrations, hashPassword, id, now, setIntegrations, userPublic, type UserRow } from '../../db.js';
import { refreshAccess } from '../../collab.js';
import { authBody } from '../../core/http/authBody.js';
import { createUser, validEmail, validPassword } from '../../kernel/auth/users.js';

export function createAdminRoutes(adminBackupRoutes?: Hono<Env>) {
  const adminRoutes = new Hono<Env>();
  adminRoutes.use('*', requireAdmin);

  adminRoutes.get('/users', (c) => {
    const users = db.prepare('SELECT * FROM users ORDER BY created_at').all() as UserRow[];
    const counts = db.prepare('SELECT owner_id, COUNT(*) AS n FROM projects WHERE deleted = 0 GROUP BY owner_id').all() as { owner_id: string; n: number }[];
    const cm = new Map(counts.map((x) => [x.owner_id, x.n]));
    return c.json({ users: users.map((u) => ({ ...userPublic(u), projects: cm.get(u.id) || 0 })) });
  });

  adminRoutes.post('/users', async (c) => {
    const b = await authBody(c);
    writeUser(c, true);
    const u = createUser(validEmail(b.email), String(b.name || ''), validPassword(b.password), !!b.isAdmin);
    return c.json({ user: userPublic(u) });
  });

  adminRoutes.patch('/users/:id', async (c) => {
    const b = await authBody(c);
    const me = writeUser(c, true);
    const uid = c.req.param('id');
    if (uid === me.id && (b.isAdmin === false || b.disabled === true)) throw new HTTPException(400, { message: "You can't remove your own admin rights or disable yourself" });
    if (b.isAdmin != null) db.prepare('UPDATE users SET is_admin = ? WHERE id = ?').run(b.isAdmin ? 1 : 0, uid);
    if (b.disabled != null) {
      db.prepare('UPDATE users SET disabled = ? WHERE id = ?').run(b.disabled ? 1 : 0, uid);
      if (b.disabled) {
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(uid);
        for (const p of db.prepare('SELECT DISTINCT project_id AS id FROM project_members WHERE user_id = ?').all(uid) as { id: string }[]) refreshAccess(p.id, uid);
      }
    }
    if (b.name) db.prepare('UPDATE users SET name = ? WHERE id = ?').run(String(b.name), uid);
    if (b.password) db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(validPassword(b.password)), uid);
    return c.json({ user: userPublic(db.prepare('SELECT * FROM users WHERE id = ?').get(uid) as UserRow) });
  });

  adminRoutes.delete('/users/:id', (c) => {
    const uid = c.req.param('id');
    if (uid === writeUser(c, true).id) throw new HTTPException(400, { message: "You can't delete yourself" });
    db.prepare('DELETE FROM users WHERE id = ?').run(uid);
    return c.json({ ok: true });
  });

  adminRoutes.get('/settings', (c) => c.json({ integrations: getIntegrations() }));
  adminRoutes.patch('/settings', async (c) => {
    const b = await authBody(c);
    writeUser(c, true);
    return c.json({ integrations: setIntegrations(b) });
  });

  if (adminBackupRoutes) adminRoutes.route('/', adminBackupRoutes);

  adminRoutes.get('/stats', (c) => {
    const q = (s: string) => (db.prepare(s).get() as { n: number }).n;
    return c.json({ users: q('SELECT COUNT(*) AS n FROM users'), projects: q('SELECT COUNT(*) AS n FROM projects WHERE deleted = 0'), documents: q('SELECT COUNT(*) AS n FROM documents WHERE deleted = 0'), updates: q('SELECT COUNT(*) AS n FROM doc_updates') });
  });
  return adminRoutes;
}

// ---------------------------------------------------------------------------
// Groups (classes / teams)

export const groupRoutes = new Hono<Env>();
groupRoutes.use('*', requireUser);

function groupView(g: Record<string, unknown>) {
  const members = db.prepare('SELECT u.id, u.name, u.email, u.color, gm.role FROM group_members gm JOIN users u ON u.id = gm.user_id WHERE gm.group_id = ? ORDER BY gm.role DESC, u.name').all(g.id);
  const projects = db.prepare('SELECT id, name, owner_id FROM projects WHERE group_id = ? AND deleted = 0').all(g.id);
  return { id: g.id, name: g.name, description: g.description, kind: g.kind, createdBy: g.created_by, members, projects };
}

function canManageGroup(user: UserRow, gid: string): boolean {
  if (user.is_admin) return true;
  const r = db.prepare("SELECT role FROM group_members WHERE group_id = ? AND user_id = ? AND role IN ('teacher','lead')").get(gid, user.id);
  return !!r;
}


function refreshGroupProjects(gid: string) {
  for (const p of db.prepare('SELECT id FROM projects WHERE group_id = ?').all(gid) as { id: string }[]) refreshAccess(p.id);
}

groupRoutes.get('/', (c) => {
  const u = c.get('user');
  const rows = u.is_admin ? db.prepare('SELECT * FROM groups ORDER BY name').all() : db.prepare('SELECT g.* FROM groups g JOIN group_members m ON m.group_id = g.id WHERE m.user_id = ? ORDER BY g.name').all(u.id);
  return c.json({ groups: (rows as Record<string, unknown>[]).map(groupView) });
});

groupRoutes.post('/', async (c) => {
  const b = await authBody(c);
  const u = writeUser(c);
  const gid = id('g');
  db.prepare('INSERT INTO groups(id, name, description, kind, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(gid, String(b.name || 'New group'), String(b.description || ''), b.kind === 'class' ? 'class' : 'team', u.id, now());
  db.prepare('INSERT INTO group_members(group_id, user_id, role) VALUES (?, ?, ?)').run(gid, u.id, b.kind === 'class' ? 'teacher' : 'lead');
  return c.json({ group: groupView(db.prepare('SELECT * FROM groups WHERE id = ?').get(gid) as Record<string, unknown>) });
});

groupRoutes.patch('/:id', async (c) => {
  const b = await authBody(c);
  const gid = c.req.param('id');
  if (!canManageGroup(writeUser(c), gid)) throw new HTTPException(403);
  if (b.name) db.prepare('UPDATE groups SET name = ? WHERE id = ?').run(String(b.name), gid);
  if (b.description != null) db.prepare('UPDATE groups SET description = ? WHERE id = ?').run(String(b.description), gid);
  return c.json({ group: groupView(db.prepare('SELECT * FROM groups WHERE id = ?').get(gid) as Record<string, unknown>) });
});

groupRoutes.delete('/:id', (c) => {
  const gid = c.req.param('id');
  if (!canManageGroup(writeUser(c), gid)) throw new HTTPException(403);
  db.prepare('DELETE FROM groups WHERE id = ?').run(gid);
  return c.json({ ok: true });
});

groupRoutes.post('/:id/members', async (c) => {
  const b = await authBody(c);
  const gid = c.req.param('id');
  if (!canManageGroup(writeUser(c), gid)) throw new HTTPException(403);
  const emails: string[] = Array.isArray(b.emails) ? b.emails : [b.email];
  const added: string[] = [];
  const missing: string[] = [];
  for (const e of emails.map((x) => String(x || '').trim().toLowerCase()).filter(Boolean)) {
    const u = db.prepare('SELECT id FROM users WHERE email = ?').get(e) as { id: string } | undefined;
    if (!u) {
      missing.push(e);
      continue;
    }
    db.prepare('INSERT INTO group_members(group_id, user_id, role) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET role = excluded.role').run(gid, u.id, ['teacher', 'lead', 'member', 'student'].includes(b.role) ? b.role : 'member');
    added.push(e);
  }
  refreshGroupProjects(gid);
  return c.json({ added, missing, group: groupView(db.prepare('SELECT * FROM groups WHERE id = ?').get(gid) as Record<string, unknown>) });
});

groupRoutes.delete('/:id/members/:uid', (c) => {
  const gid = c.req.param('id');
  if (!canManageGroup(writeUser(c), gid)) throw new HTTPException(403);
  db.prepare('DELETE FROM group_members WHERE group_id = ? AND user_id = ?').run(gid, c.req.param('uid'));
  refreshGroupProjects(gid);
  return c.json({ ok: true });
});
