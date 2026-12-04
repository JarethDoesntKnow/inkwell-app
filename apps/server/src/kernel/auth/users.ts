import { HTTPException } from 'hono/http-exception';
import { isEmailAddress } from '../../core/http/email.js';
import { db, hashPassword, id, now, type UserRow } from '../../db.js';

const COLORS = ['#7c6cf2', '#e5534b', '#3fb950', '#d29922', '#58a6ff', '#db61a2', '#f0883e', '#39c5cf', '#a371f7', '#8bc34a'];

export function validEmail(e: unknown): string {
  const s = String(e || '').trim().toLowerCase();
  if (!isEmailAddress(s)) throw new HTTPException(400, { message: 'Enter a valid email address' });
  return s;
}
export function validPassword(p: unknown): string {
  const s = String(p || '');
  if (s.length < 8) throw new HTTPException(400, { message: 'Password must be at least 8 characters' });
  return s;
}

export function createUser(email: string, name: string, password: string, isAdmin = false): UserRow {
  const exists = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (exists) throw new HTTPException(409, { message: 'An account with this email already exists' });
  const count = (db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
  const u: UserRow = { id: id('u'), email, name: name.trim() || email.split('@')[0], password_hash: hashPassword(password), is_admin: isAdmin ? 1 : 0, disabled: 0, color: COLORS[count % COLORS.length], prefs: '{}', created_at: now() };
  db.prepare('INSERT INTO users(id, email, name, password_hash, is_admin, disabled, color, prefs, created_at) VALUES (@id, @email, @name, @password_hash, @is_admin, @disabled, @color, @prefs, @created_at)').run(u);
  db.prepare('INSERT OR IGNORE INTO goals(user_id) VALUES (?)').run(u.id);
  return u;
}
