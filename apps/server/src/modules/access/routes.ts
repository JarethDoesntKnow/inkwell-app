import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { projectAccess, unlockProject, writeUser, type Env } from '../../auth.js';
import { db, id, now, projectRole, ROLE_RANK, type ProjectRow, type Role, type UserRow } from '../../db.js';
import { refreshAccess } from '../../collab.js';
import { attemptLimit, passwordWindowMs, requestPeer } from '../../core/http/attemptLimit.js';
import { isEmailAddress } from '../../core/http/email.js';
import { projectBody } from '../../core/http/projectBody.js';
import { notify } from '#modules/notifications';

export const publicAccessRoutes = new Hono<Env>();
publicAccessRoutes.get('/invites/:token', (c) => {
  const inv = db.prepare('SELECT i.role, i.revoked, i.expires_at AS expiresAt, p.name, p.id AS projectId, u.name AS inviter FROM invites i JOIN projects p ON p.id = i.project_id LEFT JOIN users u ON u.id = i.created_by WHERE i.token = ?').get(c.req.param('token')) as Record<string, unknown> | undefined;
  if (!inv || inv.revoked) return c.json({ error: 'This invite link is invalid or was revoked' }, 404);
  return c.json({ invite: inv });
});

const unlockAttempts = attemptLimit(10, passwordWindowMs);

export const unlockRoutes = new Hono<Env>();
unlockRoutes.post('/projects/:id/unlock', async (c) => {
  const b = await projectBody(c);
  const pid = c.req.param('id');
  const { role } = projectRole(pid, writeUser(c).id);
  if (!role) throw new HTTPException(403, { message: 'You do not have access to this project' });
  const key = JSON.stringify([requestPeer(c), pid]);
  unlockAttempts.check(key);
  if (!unlockProject(c.get('session'), pid, String(b.password || ''))) {
    unlockAttempts.record(key);
    throw new HTTPException(401, { message: 'Wrong project password' });
  }
  return c.json({ ok: true });
});


export const membershipRoutes = new Hono<Env>();
membershipRoutes.get('/projects/:id/members', (c) => {
  const a = projectAccess(c.req.param('id'), c.get('user'), c.get('session'));
  const members = db.prepare('SELECT u.id, u.name, u.email, u.color, m.role, m.revision_admin AS revisionAdmin FROM project_members m JOIN users u ON u.id = m.user_id WHERE m.project_id = ? ORDER BY u.name').all(a.project.id) as Record<string, unknown>[];
  if (a.project.group_id) {
    const gms = db.prepare('SELECT u.id, u.name, u.email, u.color, gm.role AS groupRole FROM group_members gm JOIN users u ON u.id = gm.user_id WHERE gm.group_id = ?').all(a.project.group_id) as Record<string, unknown>[];
    for (const g of gms) if (!members.some((m) => m.id === g.id)) members.push({ ...g, role: projectRole(a.project.id, g.id as string).role, viaGroup: true, revisionAdmin: projectRole(a.project.id, g.id as string).revisionAdmin ? 1 : 0 });
  }
  const invites = ROLE_RANK[a.role] >= ROLE_RANK.editor ? db.prepare('SELECT token, role, email, created_at AS createdAt, expires_at AS expiresAt, max_uses AS maxUses, uses FROM invites WHERE project_id = ? AND revoked = 0 ORDER BY created_at DESC').all(a.project.id) : [];
  return c.json({ members: members.map((m) => ({ ...m, revisionAdmin: !!m.revisionAdmin })), invites, myRole: a.role, revisionAdmin: a.revisionAdmin });
});

membershipRoutes.post('/projects/:id/members', async (c) => {
  const b = await projectBody(c);
  const pid = c.req.param('id');
  const a = projectAccess(pid, writeUser(c), c.get('session'), 'editor');
  const role: Role = ['editor', 'commenter', 'viewer'].includes(b.role || '') ? b.role as Role : 'viewer';
  if (a.role !== 'owner' && role === 'editor' && a.role !== 'editor') throw new HTTPException(403);
  const target = db.prepare('SELECT * FROM users WHERE email = ? OR id = ?').get(String(b.email || '').toLowerCase(), String(b.userId || '')) as UserRow | undefined;
  if (!target) throw new HTTPException(404, { message: 'No user with that email. Send them an invite link instead.' });
  if (target.id === a.project.owner_id) throw new HTTPException(400, { message: 'That user owns this project' });
  db.prepare('INSERT INTO project_members(project_id, user_id, role, revision_admin, added_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(project_id, user_id) DO UPDATE SET role = excluded.role, revision_admin = excluded.revision_admin').run(pid, target.id, role, b.revisionAdmin ? 1 : 0, now());
  refreshAccess(pid, target.id);
  notify(target.id, 'share', `${c.get('user').name} shared “${a.project.name}” with you`, `You can now ${role === 'viewer' ? 'read' : role === 'commenter' ? 'comment on' : 'edit'} this project.`, `/p/${pid}`, c.get('user').id);
  return c.json({ ok: true });
});

membershipRoutes.patch('/projects/:id/members/:uid', async (c) => {
  const b = await projectBody(c);
  const pid = c.req.param('id');
  const a = projectAccess(pid, writeUser(c), c.get('session'), 'editor');
  if (a.role !== 'owner' && !a.revisionAdmin) throw new HTTPException(403, { message: 'Only the owner can change roles' });
  if (b.role && ['editor', 'commenter', 'viewer'].includes(b.role || '')) db.prepare('UPDATE project_members SET role = ? WHERE project_id = ? AND user_id = ?').run(b.role, pid, c.req.param('uid'));
  if (b.revisionAdmin != null) db.prepare('UPDATE project_members SET revision_admin = ? WHERE project_id = ? AND user_id = ?').run(b.revisionAdmin ? 1 : 0, pid, c.req.param('uid'));
  refreshAccess(pid, c.req.param('uid'));
  return c.json({ ok: true });
});

membershipRoutes.delete('/projects/:id/members/:uid', (c) => {
  const pid = c.req.param('id');
  const uid = c.req.param('uid');
  const a = projectAccess(pid, writeUser(c), c.get('session'), uid === c.get('user').id ? 'viewer' : 'owner');
  if (uid === a.project.owner_id) throw new HTTPException(400, { message: 'The owner cannot be removed' });
  db.prepare('DELETE FROM project_members WHERE project_id = ? AND user_id = ?').run(pid, uid);
  refreshAccess(pid, uid);
  return c.json({ ok: true });
});

membershipRoutes.post('/projects/:id/invites', async (c) => {
  const b = await projectBody(c);
  const pid = c.req.param('id');
  const a = projectAccess(pid, writeUser(c), c.get('session'), 'editor');
  const role: Role = ['editor', 'commenter', 'viewer'].includes(b.role || '') ? b.role as Role : 'viewer';
  const token = id('i') + id();
  db.prepare('INSERT INTO invites(token, project_id, role, email, created_by, created_at, expires_at, max_uses) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(token, pid, role, b.email || null, c.get('user').id, now(), b.expiresDays ? now() + Number(b.expiresDays) * 86400_000 : null, b.maxUses ? Number(b.maxUses) : null);
  void a;
  return c.json({ token, url: `/invite/${token}` });
});

membershipRoutes.delete('/projects/:id/invites/:token', (c) => {
  projectAccess(c.req.param('id'), writeUser(c), c.get('session'), 'editor');
  db.prepare('UPDATE invites SET revoked = 1 WHERE token = ? AND project_id = ?').run(c.req.param('token'), c.req.param('id'));
  return c.json({ ok: true });
});

membershipRoutes.post('/invites/:token/accept', (c) => {
  const u = writeUser(c);
  const inv = db.prepare('SELECT * FROM invites WHERE token = ? AND revoked = 0').get(c.req.param('token')) as Record<string, unknown> | undefined;
  if (!inv) throw new HTTPException(404, { message: 'This invite link is invalid or was revoked' });
  if (inv.expires_at && Number(inv.expires_at) < now()) throw new HTTPException(410, { message: 'This invite link has expired' });
  if (inv.max_uses && Number(inv.uses) >= Number(inv.max_uses)) throw new HTTPException(410, { message: 'This invite link has been used up' });
  const pid = inv.project_id as string;
  const p = db.prepare('SELECT * FROM projects WHERE id = ? AND deleted = 0').get(pid) as ProjectRow | undefined;
  if (!p) throw new HTTPException(404, { message: 'Project not found' });
  const cur = projectRole(pid, u.id).role;
  if (!cur || ROLE_RANK[cur] < ROLE_RANK[inv.role as Role]) db.prepare('INSERT INTO project_members(project_id, user_id, role, added_at) VALUES (?, ?, ?, ?) ON CONFLICT(project_id, user_id) DO UPDATE SET role = excluded.role').run(pid, u.id, inv.role, now());
  db.prepare('UPDATE invites SET uses = uses + 1 WHERE token = ?').run(inv.token);
  if (inv.created_by) notify(inv.created_by as string, 'invite', `${u.name} joined “${p.name}”`, `Joined as ${inv.role}.`, `/p/${pid}`, u.id);
  return c.json({ projectId: pid, hasPassword: !!p.password_hash });
});

membershipRoutes.get('/users/search', (c) => {
  const query = (c.req.query('q') || '').trim().toLowerCase();
  if (query.length < 2) return c.json({ users: [] });

  const user = writeUser(c);
  const q = `%${query}%`;
  const select = 'SELECT id, name, email, color FROM users WHERE disabled = 0';
  const partial = '(lower(name) LIKE ? OR lower(email) LIKE ?)';
  if (user.is_admin) {
    const rows = db.prepare(`${select} AND ${partial} LIMIT 10`).all(q, q);
    return c.json({ users: rows });
  }

  if (isEmailAddress(query)) {
    const exact = db.prepare(`${select} AND email = ? COLLATE NOCASE LIMIT 1`).get(query);
    if (exact) return c.json({ users: [exact] });
  }

  const rows = db.prepare(`
    WITH shared_projects AS (
      SELECT p.id, p.owner_id
      FROM projects p
      LEFT JOIN project_members m ON m.project_id = p.id AND m.user_id = ?
      WHERE p.deleted = 0 AND (p.owner_id = ? OR m.user_id IS NOT NULL)
    )
    ${select} AND ${partial} AND id IN (
      SELECT owner_id FROM shared_projects
      UNION
      SELECT m.user_id FROM project_members m JOIN shared_projects p ON p.id = m.project_id
    )
    LIMIT 10
  `).all(user.id, user.id, q, q);
  return c.json({ users: rows });
});
