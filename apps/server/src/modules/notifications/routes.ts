import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { requireUser, writeUser, type Env } from '../../auth.js';
import { authBody } from '../../core/http/authBody.js';
import { db, now } from '../../db.js';
import { jsonText } from '../../safeJson.js';
import { listNotifications, subscribe } from './inbox.js';

export const notificationRoutes = new Hono<Env>();

notificationRoutes.get('/notifications', requireUser, (c) => {
  const u = c.get('user');
  const list = listNotifications(u.id);
  return c.json({ notifications: list, unread: list.filter((n) => !n.readAt).length });
});

notificationRoutes.post('/notifications/read', requireUser, async (c) => {
  const b = await authBody(c);
  const u = writeUser(c);
  if (Array.isArray(b.ids) && b.ids.length) {
    const stmt = db.prepare('UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ?');
    for (const i of b.ids) stmt.run(now(), i, u.id);
  } else db.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL').run(now(), u.id);
  return c.json({ ok: true });
});

notificationRoutes.get('/events', requireUser, (c) => {
  const u = c.get('user');
  return streamSSE(c, async (stream) => {
    const off = subscribe(u.id, (n) => {
      void stream.writeSSE({ event: 'notification', data: jsonText(n) });
    });
    stream.onAbort(() => off());
    while (!stream.aborted) {
      await stream.writeSSE({ event: 'ping', data: String(Date.now()) });
      await stream.sleep(25000);
    }
    off();
  });
});
