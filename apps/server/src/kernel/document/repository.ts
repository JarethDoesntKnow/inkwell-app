import * as Y from 'yjs';
import { HTTPException } from 'hono/http-exception';
import { replaceScriptInYdoc } from '@inkwell/shared/kernel';
import { type ScriptDoc } from '@inkwell/shared/kernel';
import { projectAccess, writeUser } from '../../auth.js';
import { saveState } from '../../collab.js';
import { logUpdate } from '../sync/updates.js';
import { db, id, now, projectRole, type DocumentRow, type ProjectRow, type Role, type UserRow } from '../../db.js';

export function docRow(docId: string): DocumentRow {
  const d = db.prepare('SELECT * FROM documents WHERE id = ? AND deleted = 0').get(docId) as DocumentRow | undefined;
  if (!d) throw new HTTPException(404, { message: 'Document not found' });
  return d;
}

export function docAccess(c: { get: (k: 'user' | 'session') => unknown }, docId: string, min: Role = 'viewer') {
  const d = docRow(docId);
  const a = projectAccess(d.project_id, c.get('user') as UserRow, c.get('session') as string, min);
  return { doc: d, ...a };
}

export function writeDocAccess(c: Parameters<typeof writeUser>[0], docId: string, min: Role = 'viewer') {
  const user = writeUser(c);
  const doc = docRow(docId);
  return { doc, user, ...projectAccess(doc.project_id, user, c.get('session'), min) };
}

export function validParent(projectId: string, value: unknown, docId?: string): string | null {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !db.prepare("SELECT id FROM documents WHERE id = ? AND project_id = ? AND kind = 'folder' AND deleted = 0").get(value, projectId)) {
    throw new HTTPException(400, { message: 'Choose an existing folder in this project as the parent.' });
  }
  let ancestor: string | null = value;
  const seen = new Set<string>();
  while (ancestor) {
    if (ancestor === docId || seen.has(ancestor)) throw new HTTPException(400, { message: 'Choose a parent folder outside this folder and its children.' });
    seen.add(ancestor);
    ancestor = (db.prepare('SELECT parent_id FROM documents WHERE id = ?').get(ancestor) as { parent_id: string | null } | undefined)?.parent_id ?? null;
  }
  return value;
}

export function insertDocumentRecord(projectId: string, kind: DocumentRow['kind'], name: string, parentId: string | null) {
  parentId = validParent(projectId, parentId);
  const did = id('d');
  const max = (db.prepare('SELECT MAX(sort) AS m FROM documents WHERE project_id = ?').get(projectId) as { m: number | null }).m || 0;
  db.prepare('INSERT INTO documents(id, project_id, parent_id, kind, name, sort, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(did, projectId, parentId, kind, name, max + 1, now(), now());
  return docRow(did);
}

export function createDocument(projectId: string, kind: DocumentRow['kind'], name: string, parentId: string | null, user: UserRow, content?: ScriptDoc | string) {
  return db.transaction(() => {
    const row = insertDocumentRecord(projectId, kind, name, parentId);
    if (kind === 'folder' || (kind === 'script' && (!content || typeof content === 'string'))) return row;
    const y = new Y.Doc();
    try {
      if (kind === 'script' && content && typeof content !== 'string') replaceScriptInYdoc(y, content);
      if (kind === 'notes') y.getText('md').insert(0, typeof content === 'string' ? content : `# ${name}\n\n`);
      if (kind === 'mindmap') {
        const m = y.getMap('mind');
        m.set('nodes', { root: { id: 'root', text: name, x: 0, y: 0, color: '' } });
        m.set('edges', {});
      }
      const nameOnDisk = `doc:${row.id}`;
      saveState(nameOnDisk, y);
      logUpdate(nameOnDisk, Y.encodeStateAsUpdate(y), user.id);
      return docRow(row.id);
    } finally {
      y.destroy();
    }
  }).immediate();
}

export function projectView(p: ProjectRow, user: UserRow) {
  const { role, revisionAdmin } = projectRole(p.id, user.id);
  const docs = db.prepare('SELECT id, parent_id AS parentId, kind, name, sort, updated_at AS updatedAt FROM documents WHERE project_id = ? AND deleted = 0 ORDER BY sort, name').all(p.id);
  return { id: p.id, name: p.name, folder: p.folder, ownerId: p.owner_id, hasPassword: !!p.password_hash, groupId: p.group_id, groupRole: p.group_role, createdAt: p.created_at, updatedAt: p.updated_at, role: role || (user.is_admin ? 'viewer' : null), revisionAdmin, documents: docs };
}

export function listProjects(userId: string) {
  return db
    .prepare(
      `SELECT DISTINCT p.* FROM projects p
       LEFT JOIN project_members m ON m.project_id = p.id AND m.user_id = ?
       LEFT JOIN group_members gm ON gm.group_id = p.group_id AND gm.user_id = ?
       WHERE p.deleted = 0 AND (p.owner_id = ? OR m.user_id IS NOT NULL OR gm.user_id IS NOT NULL)
       ORDER BY p.updated_at DESC`,
    )
    .all(userId, userId, userId) as ProjectRow[];
}

export function projectRow(id: string) {
  return db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as ProjectRow;
}

export function insertProject(pid: string, name: string, u: UserRow, folder: string) {
  db.prepare('INSERT INTO projects(id, name, owner_id, folder, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(pid, name, u.id, folder, now(), now());
  db.prepare('INSERT INTO project_members(project_id, user_id, role, revision_admin, added_at) VALUES (?, ?, ?, 1, ?)').run(pid, u.id, 'owner', now());
}

export function updateProjectDetails(pid: string, details: { name?: string; folder?: string }) {
  if (details.name != null) db.prepare('UPDATE projects SET name = ?, updated_at = ? WHERE id = ?').run(String(details.name).slice(0, 120), now(), pid);
  if (details.folder != null) db.prepare('UPDATE projects SET folder = ? WHERE id = ?').run(String(details.folder), pid);
}

export function deleteProject(id: string) {
  db.prepare('UPDATE projects SET deleted = 1 WHERE id = ?').run(id);
}

export function projectDocuments(projectId: string) {
  return db.prepare('SELECT * FROM documents WHERE project_id = ? AND deleted = 0 ORDER BY sort').all(projectId) as DocumentRow[];
}

export function insertCopiedDocument(id: string, projectId: string, parentId: string | null, source: DocumentRow) {
  db.prepare('INSERT INTO documents(id, project_id, parent_id, kind, name, sort, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, projectId, parentId, source.kind, source.name, source.sort, now(), now());
}

export function updateDocument(doc: DocumentRow, b: { name?: string; parentId?: string; sort?: number | null }) {
  const parent = 'parentId' in b ? validParent(doc.project_id, b.parentId, doc.id) : null;
  if (b.name != null) db.prepare('UPDATE documents SET name = ?, updated_at = ? WHERE id = ?').run(String(b.name).slice(0, 120), now(), doc.id);
  if ('parentId' in b) db.prepare('UPDATE documents SET parent_id = ? WHERE id = ?').run(parent, doc.id);
  if (b.sort != null) db.prepare('UPDATE documents SET sort = ? WHERE id = ?').run(Number(b.sort), doc.id);
  return docRow(doc.id);
}

export function deleteDocument(docId: string) {
  const ids = [docId];
  // folders delete their children
  for (let i = 0; i < ids.length; i++) for (const ch of db.prepare('SELECT id FROM documents WHERE parent_id = ?').all(ids[i]) as { id: string }[]) ids.push(ch.id);
  for (const x of ids) db.prepare('UPDATE documents SET deleted = 1 WHERE id = ?').run(x);
  return ids;
}

export function searchableDocuments(projectId: string) {
  return db.prepare("SELECT * FROM documents WHERE project_id = ? AND deleted = 0 AND kind != 'folder'").all(projectId) as DocumentRow[];
}
