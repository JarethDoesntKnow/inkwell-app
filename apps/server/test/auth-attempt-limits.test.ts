import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';

vi.hoisted(() => {
  process.env.DB_FILE = ':memory:';
  process.env.DATA_DIR = process.env.HOME + '/.cache/inkwell-qa/tmp/sec-auth-attempts-' + process.pid;
});

const { app } = await import('../src/index.js');
const { attemptLimit } = await import('../src/core/http/attemptLimit.js');
const { config } = await import('../src/config.js');
const { db, hashPassword } = await import('../src/db.js');
const { createSession } = await import('../src/auth.js');
const { rmSync } = await import('node:fs');
const password = 'correct-password';
const message = 'Too many attempts. Try again in a few minutes.';
const quarterHour = 15 * 60_000;
const hour = 60 * 60_000;
let now = Date.now();

beforeEach(() => {
  now += hour;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
});

afterEach(() => vi.restoreAllMocks());
afterAll(() => {
  db.close();
  rmSync(config.dataDir, { recursive: true, force: true });
});

function post(path: string, body: object, ip = '192.0.2.1', headers: Record<string, string> = {}) {
  return app.request('/api' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  }, { incoming: { socket: { remoteAddress: ip } } });
}

const login = (email: string, supplied = 'wrong', ip?: string) => post('/auth/login', { email, password: supplied }, ip);

async function expectLimited(response: Response) {
  expect(response.status).toBe(429);
  expect(await response.json()).toEqual({ error: message });
}

function addUser(email: string) {
  db.prepare('INSERT INTO users(id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, 1)')
    .run(email, email, email, hashPassword(password));
}

beforeAll(() => addUser('existing@example.com'));

test('a full limiter evicts its oldest entry instead of locking out new users', () => {
  const limiter = attemptLimit(10, quarterHour);
  for (let i = 0; i < 10; i++) limiter.record('oldest');
  expect(() => limiter.check('oldest')).toThrow(message);
  for (let i = 0; i < 10_000; i++) {
    limiter.check(String(i));
    limiter.record(String(i));
  }
  // builder: Junk keys must not refuse a first attempt from someone new.
  expect(() => limiter.check('new')).not.toThrow();
  // builder: Capacity stays bounded: the oldest entry was evicted to make room.
  expect(() => limiter.check('oldest')).not.toThrow();
  for (let i = 0; i < 10; i++) limiter.record('latest');
  expect(() => limiter.check('latest')).toThrow(message);
});

test('login caps failures per IP and normalized email, then recovers', async () => {
  const email = 'limited@example.com';
  addUser(email);
  for (let i = 0; i < 10; i++) expect((await login(email)).status).toBe(401);
  await expectLimited(await login(' LIMITED@EXAMPLE.COM ', password));
  expect((await login(email, password, '192.0.2.2')).status).toBe(200);
  now += quarterHour;
  expect((await login(email, password)).status).toBe(200);
});

test('successful login clears the email counter but leaves the IP counter in place', async () => {
  const email = 'recovery@example.com';
  addUser(email);
  for (let i = 0; i < 9; i++) expect((await login(email)).status).toBe(401);
  const success = await login(email, password);
  expect(success.status).toBe(200);
  expect(success.headers.get('Set-Cookie')).toContain('inkwell_session=');
  for (let i = 0; i < 10; i++) expect((await login(email)).status).toBe(401);
  for (let i = 0; i < 31; i++) expect((await login(`missing${i}@example.com`)).status).toBe(401);
  await expectLimited(await login('another@example.com'));
  now += quarterHour;
  expect((await login(email, password)).status).toBe(200);
});

test('loopback login uses the email counter and ignores forwarded headers', async () => {
  const email = 'proxy@example.com';
  addUser(email);
  for (let i = 0; i < 10; i++) {
    const response = await post('/auth/login', { email, password: 'wrong' }, '::ffff:127.0.0.1', {
      'X-Forwarded-For': `192.0.2.${i + 1}`,
    });
    expect(response.status).toBe(401);
  }
  await expectLimited(await login(email, password, '::1'));
  expect((await login('other-proxy@example.com', password, '::1')).status).toBe(401);
});

test.each(['/setup', '/auth/signup'])('%s caps requests per IP for one hour', async (path) => {
  for (let i = 0; i < 10; i++) expect((await post(path, {})).status).toBe(path === '/setup' ? 409 : 400);
  await expectLimited(await post(path, {}));
  expect((await post(path, {}, '192.0.2.2')).status).toBe(path === '/setup' ? 409 : 400);
  now += hour;
  expect((await post(path, {})).status).toBe(path === '/setup' ? 409 : 400);
});

// builder: Loopback is the local proxy (Tailscale Funnel) or the desktop app, not one client, so it must not share one cap.
test.each(['/setup', '/auth/signup'])('%s does not cap loopback peers as one client', async (path) => {
  for (let i = 0; i < 15; i++) expect((await post(path, {}, '127.0.0.1')).status).toBe(path === '/setup' ? 409 : 400);
});

test('project unlock caps failures per IP and project and recovers after 15 minutes', async () => {
  const email = 'unlock@example.com';
  addUser(email);
  const create = db.prepare('INSERT INTO projects(id, name, owner_id, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)');
  const hash = hashPassword(password);
  for (const id of ['one', 'two']) create.run(id, id, email, hash);
  const cookie = 'inkwell_session=' + createSession(email);
  const unlock = (id: string, supplied: string, ip?: string) => post(`/projects/${id}/unlock`, { password: supplied }, ip, { Cookie: cookie });
  for (let i = 0; i < 10; i++) expect((await unlock('one', 'wrong')).status).toBe(401);
  await expectLimited(await unlock('one', password));
  expect((await unlock('two', password)).status).toBe(200);
  expect((await unlock('one', password, '192.0.2.2')).status).toBe(200);
  now += quarterHour;
  expect((await unlock('one', password)).status).toBe(200);
});
