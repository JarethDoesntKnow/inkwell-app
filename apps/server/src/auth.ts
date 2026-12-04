import { jsonText } from './safeJson.js';
import type { Context, MiddlewareHandler } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { HTTPException } from 'hono/http-exception';
import { randomBytes } from 'node:crypto';
import { config } from './config.js';
import { db, now, projectRole, ROLE_RANK, type ProjectRow, type Role, type UserRow, verifyPassword } from './db.js';

export const COOKIE = 'inkwell_session';

export type Env = { Variables: { user: UserRow; session: string } };

export function createSession(userId: string): string {
  const token = randomBytes(32).toString('base64url');
  const t = now();
  db.prepare('INSERT INTO sessions(token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(token, userId, t, t + config.sessionDays * 86400_000);
  return token;
}

export function setSessionCookie(c: Context, token: string) {
  setCookie(c, COOKIE, token, { httpOnly: true, sameSite: 'Lax', path: '/', secure: config.secureCookies, maxAge: config.sessionDays * 86400 });
}

export function clearSession(c: Context) {
  const t = getCookie(c, COOKIE);
  if (t) db.prepare('DELETE FROM sessions WHERE token = ?').run(t);
  deleteCookie(c, COOKIE, { path: '/' });
}

export function userForToken(token: string | undefined | null): { user: UserRow; token: string } | null {
  if (!token) return null;
  const row = db.prepare('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires_at > ? AND u.disabled = 0').get(token, now()) as UserRow | undefined;
  return row ? { user: row, token } : null;
}

export function parseCookieHeader(h: string | null | undefined, name = COOKIE): string | null {
  if (!h) return null;
  for (const part of h.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

export const withUser: MiddlewareHandler<Env> = async (c, next) => {
  const token = getCookie(c, COOKIE) || c.req.header('authorization')?.replace(/^Bearer\s+/i, '');
  const s = userForToken(token);
  if (s) {
    c.set('user', s.user);
    c.set('session', s.token);
  }
  await next();
};

// Re-resolve the actor after asynchronous work, immediately before a mutation.
export function writeUser(c: Pick<Context<Env>, 'get'>, admin = false): UserRow {
  const actor = c.get('user');
  const session = c.get('session');
  // Internal route callers may provide an authenticated user without a session.
  const user = session ? userForToken(session)?.user : actor &&
    db.prepare('SELECT * FROM users WHERE id = ? AND disabled = 0').get(actor.id) as UserRow | undefined;
  if (!user || user.id !== actor?.id) throw new HTTPException(401, { message: 'Sign in required' });
  if (admin && !user.is_admin) throw new HTTPException(403, { message: 'Administrators only' });
  return user;
}

export const requireUser: MiddlewareHandler<Env> = async (c, next) => {
  if (!c.get('user')) throw new HTTPException(401, { message: 'Sign in required' });
  await next();
};

export const requireAdmin: MiddlewareHandler<Env> = async (c, next) => {
  const u = c.get('user');
  if (!u) throw new HTTPException(401, { message: 'Sign in required' });
  if (!u.is_admin) throw new HTTPException(403, { message: 'Administrators only' });
  await next();
};

export function sessionUnlocked(token: string, projectId: string): boolean {
  const row = db.prepare('SELECT unlocked FROM sessions WHERE token = ?').get(token) as { unlocked: string } | undefined;
  if (!row) return false;
  try {
    return (JSON.parse(row.unlocked) as string[]).includes(projectId);
  } catch {
    return false;
  }
}

export function unlockProject(token: string, projectId: string, password: string): boolean {
  const p = db.prepare('SELECT password_hash FROM projects WHERE id = ?').get(projectId) as { password_hash: string | null } | undefined;
  if (!p?.password_hash) return true;
  if (!verifyPassword(password, p.password_hash)) return false;
  const row = db.prepare('SELECT unlocked FROM sessions WHERE token = ?').get(token) as { unlocked: string };
  const list = new Set<string>(JSON.parse(row.unlocked || '[]'));
  list.add(projectId);
  db.prepare('UPDATE sessions SET unlocked = ? WHERE token = ?').run(jsonText([...list]), token);
  return true;
}

export interface Access {
  project: ProjectRow;
  role: Role;
  revisionAdmin: boolean;
}

/** Resolve access to a project; throws 403/404/423 (locked by project password). */
export function projectAccess(projectId: string, user: UserRow, token: string, min: Role = 'viewer'): Access {
  const project = db.prepare('SELECT * FROM projects WHERE id = ? AND deleted = 0').get(projectId) as ProjectRow | undefined;
  if (!project) throw new HTTPException(404, { message: 'Project not found' });
  let { role, revisionAdmin } = projectRole(projectId, user.id);
  if (!role && user.is_admin) {
    role = 'viewer';
  }
  if (!role) throw new HTTPException(403, { message: 'You do not have access to this project' });
  if (project.password_hash && role !== 'owner' && !sessionUnlocked(token, projectId)) throw new HTTPException(423, { message: 'This project is password protected' });
  if (ROLE_RANK[role] < ROLE_RANK[min]) throw new HTTPException(403, { message: `Requires ${min} access` });
  return { project, role, revisionAdmin };
}

/** Drop a project from every session's unlocked list. */
export function forgetUnlocks(projectId: string) {
  const rows = db.prepare('SELECT token, unlocked FROM sessions WHERE unlocked LIKE ?').all(`%${jsonText(projectId)}%`) as { token: string; unlocked: string }[];
  for (const row of rows) {
    let list: unknown;
    try {
      list = JSON.parse(row.unlocked || '[]');
    } catch {
      list = [];
    }
    const kept = Array.isArray(list) ? list.filter((x) => x !== projectId) : [];
    db.prepare('UPDATE sessions SET unlocked = ? WHERE token = ?').run(jsonText(kept), row.token);
  }
}
