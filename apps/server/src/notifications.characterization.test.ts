import { expect, test, vi } from 'vitest';
import { Hono } from 'hono';
import type { Env } from './auth.js';

vi.hoisted(() => { process.env.DB_FILE = ':memory:'; });
const { db } = await import('./db.js');
const { notify, subscribe } = await import('#modules/notifications');
const { authRoutes } = await import('./routes/auth.js');

test('unsubscribing stops delivery while reconnect and read state use durable notifications', async () => {
  const userId = 'inbox-user';
  db.prepare('INSERT INTO users(id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)').run(userId, 'inbox@example.test', 'Inbox', 'unused', 1);
  const app = new Hono<Env>();
  app.use('*', async (c, next) => {
    c.set('user', db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as Env['Variables']['user']);
    await next();
  });
  app.route('/api', authRoutes);

  const listener = vi.fn();
  const unsubscribe = subscribe(userId, listener);
  notify(userId, 'mention', 'First notification');
  expect(listener).toHaveBeenCalledOnce();
  unsubscribe();

  const events = await app.request('/api/events');
  expect(events.headers.get('content-type')).toMatch(/text\/event-stream/);
  const reader = events.body!.getReader();
  try {
    const decoder = new TextDecoder();
    expect(decoder.decode((await reader.read()).value)).toContain('event: ping');
    notify(userId, 'mention', 'After reconnect');
    const event = decoder.decode((await reader.read()).value);
    expect(event).toContain('event: notification');
    expect(event).toContain('After reconnect');
    expect(listener).toHaveBeenCalledOnce();
  } finally {
    await reader.cancel();
  }

  const inbox = async () => (await app.request('/api/notifications')).json();
  const { notifications, unread } = await inbox();
  expect(unread).toBe(2);
  expect(notifications.map((n: { title: string }) => n.title)).toEqual(expect.arrayContaining(['First notification', 'After reconnect']));
  const id = notifications.find((n: { title: string }) => n.title === 'After reconnect').id;
  const read = (body: object) => app.request('/api/notifications/read', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  expect((await read({ ids: [id] })).status).toBe(200);
  expect(await inbox()).toMatchObject({ unread: 1, notifications: expect.arrayContaining([{ ...notifications.find((n: { id: string }) => n.id === id), readAt: expect.any(Number) }]) });
  expect((await read({})).status).toBe(200);
  expect(await inbox()).toMatchObject({ unread: 0 });
});
