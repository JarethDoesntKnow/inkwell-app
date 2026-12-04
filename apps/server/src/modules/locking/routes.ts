import { HTTPException } from 'hono/http-exception';
import { Hono } from 'hono';
import * as Y from 'yjs';
import type { Env } from '../../auth.js';
import { canEditScripts } from '../../db.js';
import { withDoc } from '../../collab.js';
import { writeDocAccess } from '../../kernel/document/repository.js';
import { readObject, textField } from '../../body.js';

export const lockingRoutes = new Hono<Env>();

lockingRoutes.post('/docs/:id/release-orphan-lock', async (c) => {
  const check = () => {
    const { doc, role, user } = writeDocAccess(c, c.req.param('id'));
    if (doc.kind !== 'script') throw new HTTPException(400, { message: 'Line locks belong to scripts' });
    if (role !== 'owner' && !user.is_admin) throw new HTTPException(403, { message: 'Only the owner or an admin can release orphaned locks' });
    return doc;
  };
  const body = await readObject(c);
  const doc = check();
  const lineId = textField(body, 'lineId', 500);
  if (!lineId) throw new HTTPException(400, { message: 'Choose a locked line' });
  let released = false;
  await withDoc(`doc:${doc.id}`, c.get('user'), (y) => {
    check();
    const visit = (parent: Y.XmlFragment | Y.XmlElement) => {
      for (const node of parent.toArray()) if (node instanceof Y.XmlElement) {
        const holder = node.getAttribute('lockedBy');
        if (node.nodeName === 'line' && node.getAttribute('id') === lineId && typeof holder === 'string' && !canEditScripts(doc.project_id, holder)) {
          node.removeAttribute('lockedBy'); released = true;
        }
        visit(node);
      }
    };
    visit(y.getXmlFragment('prosemirror'));
  });
  if (!released) throw new HTTPException(409, { message: 'This line has no orphaned lock to release' });
  return c.json({ ok: true });
});
