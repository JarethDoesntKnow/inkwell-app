import { db, id, now } from '../../db.js';

type Listener = (n: NotificationOut) => void;
const listeners = new Map<string, Set<Listener>>();

export interface NotificationOut {
  id: string;
  kind: string;
  title: string;
  body: string;
  link: string;
  actorId: string | null;
  createdAt: number;
  readAt: number | null;
}

export function notify(userId: string, kind: string, title: string, body = '', link = '', actorId: string | null = null) {
  const n: NotificationOut = { id: id('n'), kind, title, body: body.slice(0, 500), link, actorId, createdAt: now(), readAt: null };
  try {
    db.prepare('INSERT INTO notifications(id, user_id, kind, title, body, link, actor_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(n.id, userId, kind, n.title, n.body, link, actorId, n.createdAt);
  } catch {
    return;
  }
  for (const l of listeners.get(userId) || []) l(n);
}

export function subscribe(userId: string, l: Listener): () => void {
  const s = listeners.get(userId) || new Set();
  s.add(l);
  listeners.set(userId, s);
  return () => s.delete(l);
}

export function listNotifications(userId: string, limit = 50): NotificationOut[] {
  return (db.prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT ?').all(userId, limit) as Record<string, unknown>[]).map((r) => ({
    id: r.id as string,
    kind: r.kind as string,
    title: r.title as string,
    body: r.body as string,
    link: r.link as string,
    actorId: (r.actor_id as string) ?? null,
    createdAt: r.created_at as number,
    readAt: (r.read_at as number) ?? null,
  }));
}
