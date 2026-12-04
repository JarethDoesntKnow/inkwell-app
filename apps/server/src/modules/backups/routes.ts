import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { requireUser, writeUser, type Env } from '../../auth.js';
import { db, getIntegrations, userPublic, type ProjectRow } from '../../db.js';
import { buildArchive } from './archive.js';
import { runBackup } from './destinations.js';

export function createAccountBackupRoutes(listNotifications: (userId: string, limit: number) => unknown) {
  const accountBackupRoutes = new Hono<Env>();

  /** Data export of an entire account: every project the user owns plus account data. */
  accountBackupRoutes.get('/me/export', requireUser, (c) => {
    const u = c.get('user');
    const projects = db.prepare('SELECT * FROM projects WHERE owner_id = ? AND deleted = 0').all(u.id) as ProjectRow[];
    const shared = db.prepare('SELECT p.* FROM projects p JOIN project_members m ON m.project_id = p.id WHERE m.user_id = ? AND p.deleted = 0 AND p.owner_id != ?').all(u.id, u.id) as ProjectRow[];
    const progress = db.prepare('SELECT day, words, pages FROM progress WHERE user_id = ? ORDER BY day').all(u.id);
    const goal = db.prepare('SELECT * FROM goals WHERE user_id = ?').get(u.id);
    const zip = buildArchive([...projects, ...shared], { kind: 'account', account: { ...userPublic(u), prefs: JSON.parse(u.prefs || '{}') }, goal, progress, notifications: listNotifications(u.id, 1000) });
    return new Response(zip as unknown as BodyInit, { headers: { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="inkwell-account-${new Date().toISOString().slice(0, 10)}.zip"` } });
  });
  return accountBackupRoutes;
}

export const adminBackupRoutes = new Hono<Env>();

adminBackupRoutes.get('/backups', (c) => c.json({ backups: db.prepare('SELECT * FROM backups ORDER BY created_at DESC LIMIT 50').all() }));
adminBackupRoutes.post('/backups', async (c) => c.json(await runBackup(() => writeUser(c, true))));
adminBackupRoutes.get('/backups/:file', (c) => {
  const f = c.req.param('file');
  if (!/^inkwell-[\w-]+\.zip$/.test(f)) throw new HTTPException(400);
  const p = join(getIntegrations().backup.dir, f);
  if (!existsSync(p)) throw new HTTPException(404);
  return new Response(readFileSync(p), { headers: { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="${f}"` } });
});
