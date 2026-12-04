import { beforeAll, expect, test, vi } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../auth.js';

vi.hoisted(() => { process.env.DB_FILE = ':memory:'; });
const { createSession } = await import('../auth.js');
const { db } = await import('../db.js');
const { projectRoutes } = await import('./projects.js');
let session: string;
const app = new Hono<Env>();
app.use('*', async (c, next) => {
  c.set('user', db.prepare('SELECT * FROM users WHERE id = ?').get('body-user') as Env['Variables']['user']);
  c.set('session', session);
  await next();
});
app.route('/api', projectRoutes);
beforeAll(() => {
  db.prepare('INSERT INTO users(id,email,name,password_hash,created_at) VALUES (?,?,?,?,?)').run('body-user','body@example.test','Body','unused',1);
  session = createSession('body-user');
  db.prepare('INSERT INTO projects(id,name,owner_id,created_at,updated_at) VALUES (?,?,?,?,?)').run('body-project','Body','body-user',1,1);
  db.prepare('INSERT INTO documents(id,project_id,kind,name,sort,created_at,updated_at) VALUES (?,?,?,?,?,?,?)').run('body-doc','body-project','script','Body',1,1,1);
});
const routes = [
  ['POST','/projects'], ['PATCH','/projects/body-project'], ['POST','/projects/body-project/unlock'],
  ['POST','/projects/body-project/members'], ['PATCH','/projects/body-project/members/other'], ['POST','/projects/body-project/invites'],
  ['POST','/projects/body-project/docs'], ['PATCH','/docs/body-doc'], ['POST','/docs/body-doc/export/pdf-batch'],
  ['POST','/docs/body-doc/restore'], ['POST','/docs/body-doc/snapshots'], ['PATCH','/docs/body-doc/snapshots/missing'],
  ['POST','/docs/body-doc/revisions/decide'], ['POST','/docs/body-doc/translate'], ['POST','/tts'],
];
for (const [method,path] of routes) test(`${method} ${path} rejects bad JSON before writes`, async () => {
  const before = db.prepare('SELECT * FROM documents').all();
  for (const body of [null, 42, 'sort', [], { name: { toString: null } }, { sort: {} }, { revisionAdmin: [] }, { recipients: [{ toString: null }] }]) {
    const response = await app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    expect(response.status, JSON.stringify(body)).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
    expect(await response.text()).toMatch(/JSON object|must be/);
  }
  const malformed = await app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: '{' });
  expect(malformed.status).toBe(400);
  expect(await malformed.text()).toContain('valid JSON object');
  expect(db.prepare('SELECT * FROM documents').all()).toEqual(before);
});
test('absent sort is not read from Object.prototype', async () => {
  const response = await app.request('/api/docs/body-doc', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: '{}' });
  expect(response.status).toBe(200);
  expect((await response.json()).document.sort).toBe(1);
});
