import { jsonText } from './safeJson.js';
import { bumpAccessVersion } from './accessVersion.js';
import Database from 'better-sqlite3';
import { join } from 'node:path';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { config, envIntegrations, type Integrations } from './config.js';

export const db = new Database(process.env.DB_FILE || join(config.dataDir, 'inkwell.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('synchronous = NORMAL');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,
  disabled INTEGER NOT NULL DEFAULT 0,
  color TEXT NOT NULL DEFAULT '#7c6cf2',
  prefs TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  unlocked TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'team',
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS group_members (
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member',
  PRIMARY KEY (group_id, user_id)
);
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  folder TEXT NOT NULL DEFAULT '',
  password_hash TEXT,
  group_id TEXT REFERENCES groups(id) ON DELETE SET NULL,
  group_role TEXT NOT NULL DEFAULT 'viewer',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS project_members (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  revision_admin INTEGER NOT NULL DEFAULT 0,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, user_id)
);
CREATE TABLE IF NOT EXISTS invites (
  token TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  email TEXT,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  max_uses INTEGER,
  uses INTEGER NOT NULL DEFAULT 0,
  revoked INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  parent_id TEXT,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  sort REAL NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS documents_project ON documents(project_id);
CREATE TABLE IF NOT EXISTS ydocs (
  name TEXT PRIMARY KEY,
  state BLOB NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS doc_updates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  ts INTEGER NOT NULL,
  user_id TEXT,
  update_data BLOB NOT NULL
);
CREATE INDEX IF NOT EXISTS doc_updates_name ON doc_updates(name, id);
CREATE TABLE IF NOT EXISTS checkpoints (
  name TEXT NOT NULL,
  upto INTEGER NOT NULL,
  state BLOB NOT NULL,
  PRIMARY KEY (name, upto)
);
CREATE TABLE IF NOT EXISTS snapshots (
  id TEXT PRIMARY KEY,
  doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'manual',
  user_id TEXT,
  created_at INTEGER NOT NULL,
  upto INTEGER NOT NULL DEFAULT 0,
  state BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  link TEXT NOT NULL DEFAULT '',
  actor_id TEXT,
  created_at INTEGER NOT NULL,
  read_at INTEGER
);
CREATE INDEX IF NOT EXISTS notifications_user ON notifications(user_id, created_at);
CREATE TABLE IF NOT EXISTS goals (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  unit TEXT NOT NULL DEFAULT 'words',
  daily_target INTEGER NOT NULL DEFAULT 500,
  project_id TEXT,
  deadline TEXT,
  total_target INTEGER
);
CREATE TABLE IF NOT EXISTS progress (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  words INTEGER NOT NULL DEFAULT 0,
  pages REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS backups (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  file TEXT NOT NULL,
  size INTEGER NOT NULL,
  targets TEXT NOT NULL DEFAULT '[]',
  error TEXT
);
`);

export function id(prefix = ''): string {
  return prefix + randomBytes(9).toString('base64url');
}

export function now(): number {
  return Date.now();
}

// ---------------------------------------------------------------------------
// passwords (scrypt)

export function hashPassword(pw: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(pw, salt, 32, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export function verifyPassword(pw: string, stored: string | null | undefined): boolean {
  if (!stored) return false;
  const [kind, salt, hash] = stored.split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const want = Buffer.from(hash, 'base64');
  const got = scryptSync(pw, Buffer.from(salt, 'base64'), want.length, { N: 16384, r: 8, p: 1 });
  return timingSafeEqual(want, got);
}

// ---------------------------------------------------------------------------
// settings

export function getIntegrations(): Integrations {
  const base = envIntegrations();
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get('integrations') as { value: string } | undefined;
  if (!row) return base;
  try {
    const o = JSON.parse(row.value);
    return deepMerge(base, o);
  } catch {
    return base;
  }
}

export function setIntegrations(v: Partial<Integrations>) {
  const cur = getIntegrations();
  const merged = deepMerge(cur, v);
  db.prepare('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run('integrations', jsonText(merged));
  return merged;
}

function deepMerge<T>(a: T, b: unknown): T {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return (b === undefined ? a : (b as T));
  const out: Record<string, unknown> = { ...(a as Record<string, unknown>) };
  for (const [k, v] of Object.entries(b as Record<string, unknown>)) {
    const av = (a as Record<string, unknown>)?.[k];
    out[k] = av && typeof av === 'object' && !Array.isArray(av) ? deepMerge(av, v) : v;
  }
  return out as T;
}

export type Role = 'owner' | 'editor' | 'commenter' | 'viewer';
export const ROLE_RANK: Record<Role, number> = { viewer: 0, commenter: 1, editor: 2, owner: 3 };

export interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  is_admin: number;
  disabled: number;
  color: string;
  prefs: string;
  created_at: number;
}

export interface ProjectRow {
  id: string;
  name: string;
  owner_id: string;
  folder: string;
  password_hash: string | null;
  group_id: string | null;
  group_role: Role;
  created_at: number;
  updated_at: number;
  deleted: number;
}

export interface DocumentRow {
  id: string;
  project_id: string;
  parent_id: string | null;
  kind: 'script' | 'notes' | 'mindmap' | 'folder';
  name: string;
  sort: number;
  created_at: number;
  updated_at: number;
  deleted: number;
}

/** Effective role of a user on a project (direct membership, group, or admin). */
export function projectRole(projectId: string, userId: string): { role: Role | null; revisionAdmin: boolean } {
  const p = db.prepare('SELECT * FROM projects WHERE id = ? AND deleted = 0').get(projectId) as ProjectRow | undefined;
  if (!p) return { role: null, revisionAdmin: false };
  if (p.owner_id === userId) return { role: 'owner', revisionAdmin: true };
  const m = db.prepare('SELECT role, revision_admin FROM project_members WHERE project_id = ? AND user_id = ?').get(projectId, userId) as { role: Role; revision_admin: number } | undefined;
  let role: Role | null = m?.role ?? null;
  let revisionAdmin = !!m?.revision_admin;
  if (p.group_id) {
    const gm = db.prepare('SELECT role FROM group_members WHERE group_id = ? AND user_id = ?').get(p.group_id, userId) as { role: string } | undefined;
    if (gm) {
      // group teachers/leads get editor + revision admin; members get the project's group role
      const gr: Role = gm.role === 'teacher' || gm.role === 'lead' ? 'editor' : p.group_role;
      if (!role || ROLE_RANK[gr] > ROLE_RANK[role]) role = gr;
      if (gm.role === 'teacher' || gm.role === 'lead') revisionAdmin = true;
    }
  }
  return { role, revisionAdmin };
}

/** Whether a user can still edit a project's scripts: an editor or more, with an account that is not disabled. */
export function canEditScripts(projectId: string, userId: string): boolean {
  const role = projectRole(projectId, userId).role;
  if (!role || ROLE_RANK[role] < ROLE_RANK.editor) return false;
  return !(db.prepare('SELECT disabled FROM users WHERE id = ?').get(userId) as { disabled: number } | undefined)?.disabled;
}

export function userPublic(u: UserRow) {
  return { id: u.id, email: u.email, name: u.name, isAdmin: !!u.is_admin, disabled: !!u.disabled, color: u.color, createdAt: u.created_at };
}

// Centralize invalidation at the write boundary so new routes cannot omit it.
db.function('bump_access_version', bumpAccessVersion);
for (const table of ['users', 'sessions', 'projects', 'project_members', 'groups', 'group_members', 'documents']) {
  for (const operation of ['INSERT', 'UPDATE', 'DELETE']) {
    db.exec(`CREATE TEMP TRIGGER access_${table}_${operation} AFTER ${operation} ON ${table}
      BEGIN SELECT bump_access_version(); END`);
  }
}
