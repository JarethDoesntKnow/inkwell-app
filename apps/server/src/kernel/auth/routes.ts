import { createHash } from 'node:crypto';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { clearSession, createSession, requireUser, setSessionCookie, writeUser, type Env } from '../../auth.js';
import { attemptLimit, passwordWindowMs, remotePeer } from '../../core/http/attemptLimit.js';
import { authBody } from '../../core/http/authBody.js';
import { db, getIntegrations, hashPassword, setIntegrations, userPublic, verifyPassword, type UserRow } from '../../db.js';
import { jsonText } from '../../safeJson.js';
import { createUser, validEmail, validPassword } from './users.js';
import { isLocalProfile } from './localProfile.js';

function account(user: UserRow) {
  return { ...userPublic(user), ...(isLocalProfile(user.id) ? { localProfile: true } : {}) };
}

export function createAuthRoutes(publicIntegrations: () => Record<string, unknown>) {
  const authRoutes = new Hono<Env>();
  const setupAttempts = attemptLimit(10, 60 * 60_000);
  const signupAttempts = attemptLimit(10, 60 * 60_000);
  const loginByEmail = attemptLimit(10, passwordWindowMs);
  const loginByIp = attemptLimit(50, passwordWindowMs);

  authRoutes.get('/setup', (c) => {
    const n = (db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
    return c.json({ needsSetup: n === 0, registration: getIntegrations().registration });
  });

  authRoutes.post('/setup', async (c) => {
    const peer = remotePeer(c);
    if (peer) {
      setupAttempts.check(peer);
      setupAttempts.record(peer);
    }
    const b = await authBody(c);
    const n = (db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
    if (n > 0) throw new HTTPException(409, { message: 'Setup already completed' });
    const u = createUser(validEmail(b.email), String(b.name || ''), validPassword(b.password), true);
    if (b.registration) setIntegrations({ registration: b.registration });
    setSessionCookie(c, createSession(u.id));
    return c.json({ user: userPublic(u) });
  });

  authRoutes.post('/auth/signup', async (c) => {
    const peer = remotePeer(c);
    if (peer) {
      signupAttempts.check(peer);
      signupAttempts.record(peer);
    }
    const b = await authBody(c);
    const reg = getIntegrations().registration;
    const n = (db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
    if (n === 0) throw new HTTPException(409, { message: 'Complete first-run setup first' });
    if (reg === 'closed') throw new HTTPException(403, { message: 'Registration is closed. Ask an administrator for an account.' });
    if (reg === 'invite') {
      const inv = b.invite && db.prepare('SELECT * FROM invites WHERE token = ? AND revoked = 0').get(String(b.invite));
      if (!inv) throw new HTTPException(403, { message: 'Registration requires an invite link' });
    }
    const u = createUser(validEmail(b.email), String(b.name || ''), validPassword(b.password));
    setSessionCookie(c, createSession(u.id));
    return c.json({ user: userPublic(u) });
  });

  authRoutes.post('/auth/login', async (c) => {
    const b = await authBody(c);
    const email = String(b.email || '').trim().toLowerCase();
    // Funnel can connect over loopback. Without a trusted proxy, forwarded IPs are unverified.
    const ip = remotePeer(c);
    const emailKey = createHash('sha256').update(JSON.stringify([ip, email])).digest('hex');
    if (ip) loginByIp.check(ip);
    loginByEmail.check(emailKey);

    const u = db.prepare('SELECT * FROM users WHERE email = ?').get(email) as UserRow | undefined;
    const valid = u && verifyPassword(String(b.password || ''), u.password_hash);
    if (!u || !valid || u.disabled) {
      loginByEmail.record(emailKey);
      if (ip) loginByIp.record(ip);
      if (u?.disabled && valid) {
        throw new HTTPException(403, { message: 'This account is disabled' });
      }
      throw new HTTPException(401, { message: 'Wrong email or password' });
    }
    setSessionCookie(c, createSession(u.id));
    loginByEmail.clear(emailKey);
    return c.json({ user: userPublic(u) });
  });

  authRoutes.post('/auth/logout', (c) => {
    clearSession(c);
    return c.json({ ok: true });
  });

  authRoutes.get('/me', (c) => {
    const u = c.get('user');
    if (!u) return c.json({ user: null, integrations: publicIntegrations() });
    return c.json({ user: account(u), prefs: JSON.parse(u.prefs || '{}'), integrations: publicIntegrations() });
  });

  authRoutes.patch('/me', requireUser, async (c) => {
    const b = await authBody(c);
    const u = writeUser(c);
    if (b.name != null) db.prepare('UPDATE users SET name = ? WHERE id = ?').run(String(b.name).slice(0, 80) || u.name, u.id);
    if (b.color != null && /^#[0-9a-f]{6}$/i.test(b.color)) db.prepare('UPDATE users SET color = ? WHERE id = ?').run(b.color, u.id);
    if (b.prefs != null) db.prepare('UPDATE users SET prefs = ? WHERE id = ?').run(jsonText({ ...JSON.parse(u.prefs || '{}'), ...b.prefs }), u.id);
    if (b.newPassword) {
      if (!verifyPassword(String(b.currentPassword || ''), u.password_hash)) throw new HTTPException(403, { message: 'Current password is wrong' });
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(validPassword(b.newPassword)), u.id);
    }
    const nu = db.prepare('SELECT * FROM users WHERE id = ?').get(u.id) as UserRow;
    return c.json({ user: account(nu), prefs: JSON.parse(nu.prefs) });
  });
  return authRoutes;
}
