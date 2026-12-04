import { afterEach, expect, test, vi } from 'vitest';

vi.hoisted(() => { process.env.DB_FILE = ':memory:'; });
const { userForToken } = await import('../src/auth.js');
const { db } = await import('../src/db.js');
const { createLocalProfileSession, isLocalProfile } = await import('../src/kernel/auth/localProfile.js');
const { createUser } = await import('../src/kernel/auth/users.js');

afterEach(() => {
  db.exec('DELETE FROM settings; DELETE FROM goals; DELETE FROM sessions; DELETE FROM users;');
});

test('the desktop creates one profile and rotates its private session on restart', () => {
  const first = createLocalProfileSession()!;
  const user = userForToken(first.value)!.user;
  expect(isLocalProfile(user.id)).toBe(true);

  const second = createLocalProfileSession()!;
  expect(second.value).not.toBe(first.value);
  expect(userForToken(first.value)).toBeNull();
  expect(userForToken(second.value)?.user.id).toBe(user.id);
  expect(db.prepare('SELECT COUNT(*) AS n FROM users').get()).toEqual({ n: 1 });
});

test('an existing account keeps its normal sign-in', () => {
  const account = createUser('existing@example.test', 'Existing account', 'example-password', true);
  expect(createLocalProfileSession()).toBeNull();
  expect(isLocalProfile(account.id)).toBe(false);
});
