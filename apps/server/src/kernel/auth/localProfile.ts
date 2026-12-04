import { randomBytes } from 'node:crypto';
import { COOKIE, createSession } from '../../auth.js';
import { db } from '../../db.js';
import { createUser } from './users.js';

const profileKey = 'desktop-local-profile';

function localProfileId(): string | undefined {
  const profile = db.prepare('SELECT value FROM settings WHERE key = ?').get(profileKey) as { value: string } | undefined;
  return profile?.value;
}

export function isLocalProfile(userId: string): boolean {
  return userId === localProfileId();
}

// The desktop launcher calls this in its private child process before opening
// the listener. There is no HTTP route that creates a local profile or session.
export const createLocalProfileSession = db.transaction((): { name: string; value: string } | null => {
  let userId = localProfileId();
  if (!userId) {
    // Earlier desktop builds used the normal sign-in screen. Keep their accounts.
    if (db.prepare('SELECT 1 FROM users LIMIT 1').get()) return null;
    userId = createUser('writer@inkwell.invalid', 'Writer', randomBytes(32).toString('base64url'), true).id;
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(profileKey, userId);
  }
  if (!db.prepare('SELECT 1 FROM users WHERE id = ? AND disabled = 0').get(userId)) return null;
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  return { name: COOKIE, value: createSession(userId) };
});
