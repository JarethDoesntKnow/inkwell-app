import { Hono } from 'hono';
import { requireUser, writeUser, type Env } from '../../auth.js';
import { db } from '../../db.js';
import { authBody } from '../../core/http/authBody.js';

function today(offsetDays = 0): string {
  const d = new Date(Date.now() - offsetDays * 86400_000);
  return d.toISOString().slice(0, 10);
}

export const goalsRoutes = new Hono<Env>();

goalsRoutes.get('/goals', requireUser, (c) => {
  const u = c.get('user');
  const goal = (db.prepare('SELECT * FROM goals WHERE user_id = ?').get(u.id) as Record<string, unknown>) || { unit: 'words', daily_target: 500 };
  const rows = db.prepare('SELECT day, words, pages FROM progress WHERE user_id = ? AND day >= ? ORDER BY day').all(u.id, today(90)) as { day: string; words: number; pages: number }[];
  const byDay = new Map(rows.map((r) => [r.day, r]));
  const target = Number(goal.daily_target) || 1;
  const val = (r?: { words: number; pages: number }) => (r ? (goal.unit === 'pages' ? r.pages : r.words) : 0);
  let streak = 0;
  for (let k = byDay.has(today()) && val(byDay.get(today())) >= target ? 0 : 1; k < 365; k++) {
    if (val(byDay.get(today(k))) >= target) streak++;
    else break;
  }
  let best = 0;
  let run = 0;
  for (let k = 89; k >= 0; k--) {
    if (val(byDay.get(today(k))) >= target) best = Math.max(best, ++run);
    else run = 0;
  }
  return c.json({ goal: { unit: goal.unit, dailyTarget: goal.daily_target, deadline: goal.deadline, totalTarget: goal.total_target, projectId: goal.project_id }, today: { day: today(), ...(byDay.get(today()) || { words: 0, pages: 0 }) }, history: rows, streak, best });
});

goalsRoutes.put('/goals', requireUser, async (c) => {
  const b = await authBody(c);
  const u = writeUser(c);
  db.prepare('INSERT INTO goals(user_id, unit, daily_target, deadline, total_target, project_id) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET unit = excluded.unit, daily_target = excluded.daily_target, deadline = excluded.deadline, total_target = excluded.total_target, project_id = excluded.project_id').run(
    u.id,
    b.unit === 'pages' ? 'pages' : 'words',
    Math.max(1, Number(b.dailyTarget) || 500),
    b.deadline || null,
    b.totalTarget ? Number(b.totalTarget) : null,
    b.projectId || null,
  );
  return c.json({ ok: true });
});

goalsRoutes.post('/progress', requireUser, async (c) => {
  const b = await authBody(c);
  const u = writeUser(c);
  const words = Math.max(0, Math.min(5000, Math.round(Number(b.words) || 0)));
  const pages = Math.max(0, Math.min(50, Number(b.pages) || 0));
  const day = typeof b.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.day) ? b.day : today();
  db.prepare('INSERT INTO progress(user_id, day, words, pages) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, day) DO UPDATE SET words = words + excluded.words, pages = pages + excluded.pages').run(u.id, day, words, pages);
  return c.json({ ok: true });
});
