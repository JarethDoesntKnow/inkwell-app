import { afterAll, beforeAll, expect, test, vi } from 'vitest';

vi.hoisted(() => {
  process.env.DB_FILE = ':memory:';
  process.env.DATA_DIR = process.env.HOME + '/.cache/inkwell-qa/tmp/sec-user-search-' + process.pid;
});

const { app } = await import('../src/index.js');
const { config } = await import('../src/config.js');
const { db } = await import('../src/db.js');
const { createSession } = await import('../src/auth.js');
const { rmSync } = await import('node:fs');
const cookies = new Map<string, string>();

beforeAll(() => {
  const addUser = db.prepare('INSERT INTO users(id, email, name, password_hash, is_admin, created_at) VALUES (?, ?, ?, ?, ?, 1)');
  for (const [id, email, name] of [
    ['admin', 'admin@example.com', 'Admin'],
    ['owner', 'owner@example.com', 'Project Owner'],
    ['member', 'member@example.com', 'Direct Member'],
    ['peer', 'peer@example.com', 'Peer Member'],
    ['stranger', 'stranger@example.com', 'Outside Person'],
    ['similar', 'other-stranger@example.com', 'Another Outside Person'],
  ]) {
    addUser.run(id, email, name, 'unused', Number(id === 'admin'));
    cookies.set(id, 'inkwell_session=' + createSession(id));
  }
  db.prepare('INSERT INTO projects(id, name, owner_id, created_at, updated_at) VALUES (?, ?, ?, 1, 1)').run('project', 'Shared project', 'owner');
  const addMember = db.prepare("INSERT INTO project_members(project_id, user_id, role, added_at) VALUES ('project', ?, 'editor', 1)");
  addMember.run('member');
  addMember.run('peer');
});

afterAll(() => {
  db.close();
  rmSync(config.dataDir, { recursive: true, force: true });
});

async function search(user: string, query: string) {
  const response = await app.request('/api/users/search?' + new URLSearchParams({ q: query }), {
    headers: { Cookie: cookies.get(user)! },
  });
  expect(response.status).toBe(200);
  const { users } = await response.json() as { users: { id: string }[] };
  return users.map((result) => result.id);
}

test('partial names and email addresses do not expose users outside shared projects', async () => {
  expect(await search('member', 'Outside')).toEqual([]);
  expect(await search('member', 'stranger@example')).toEqual([]);
});

test('a case-insensitive exact email returns only the matching account', async () => {
  expect(await search('member', ' STRANGER@EXAMPLE.COM ')).toEqual(['stranger']);
});

test('partial matching includes project owners, direct members, and fellow members', async () => {
  expect(await search('member', 'project own')).toEqual(['owner']);
  expect(await search('owner', 'direct mem')).toEqual(['member']);
  expect(await search('member', 'peer@exam')).toEqual(['peer']);
});

test('admins can still search across accounts and all users need two characters', async () => {
  expect(await search('admin', 'stranger@example')).toEqual(expect.arrayContaining(['stranger', 'similar']));
  expect(await search('admin', 's')).toEqual([]);
  expect(await search('member', ' ')).toEqual([]);
});
