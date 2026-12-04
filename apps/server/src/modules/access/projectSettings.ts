import { HTTPException } from 'hono/http-exception';
import { forgetUnlocks } from '../../auth.js';
import { refreshAccess } from '../../collab.js';
import { setProjectGroup, setProjectPassword } from '../../kernel/document/projectRows.js';
import { db, type Role } from '../../db.js';

export function updateProjectAccess(pid: string, role: Role, b: { password?: string; groupId?: string; groupRole?: string }) {
  if ('password' in b) {
    if (role !== 'owner') throw new HTTPException(403, { message: 'Only the owner can change the project password' });
    setProjectPassword(pid, b.password);
    // an unlock was for the old password: everyone but the owner unlocks again, over HTTP and on open sockets alike
    forgetUnlocks(pid);
    refreshAccess(pid);
  }
  if ('groupId' in b) {
    if (role !== 'owner') throw new HTTPException(403, { message: 'Only the owner can share with a group' });
    if (b.groupId && !db.prepare('SELECT id FROM groups WHERE id = ?').get(b.groupId)) throw new HTTPException(400, { message: 'Choose an existing group.' });
    setProjectGroup(pid, b.groupId || null, ['viewer', 'commenter', 'editor'].includes(b.groupRole || '') ? b.groupRole : 'viewer');
    refreshAccess(pid);
  }
}
