import { db, hashPassword, now } from '../../db.js';

export function setProjectPassword(projectId: string, password: string | undefined) {
  db.prepare('UPDATE projects SET password_hash = ? WHERE id = ?').run(password ? hashPassword(String(password)) : null, projectId);
}

export function setProjectGroup(projectId: string, groupId: string | null, role: string | undefined) {
  db.prepare('UPDATE projects SET group_id = ?, group_role = ? WHERE id = ?').run(groupId, role, projectId);
}

export function touchProject(projectId: string) {
  db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(now(), projectId);
}
