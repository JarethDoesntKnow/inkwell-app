import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { applyRevisionDecision } from '@inkwell/shared/modules/revisions';
import type { Env } from '../../auth.js';
import { withDoc } from '../../collab.js';
import { projectBody } from '../../core/http/projectBody.js';
import { docAccess, writeDocAccess } from '../../kernel/document/repository.js';

export const revisionRoutes = new Hono<Env>();

/** Asked by the editor right before it applies an accept/reject itself (so it is undoable). */
revisionRoutes.get('/docs/:id/revisions/can-decide', (c) => {
  const { revisionAdmin, role } = docAccess(c, c.req.param('id'), 'editor');
  if (!revisionAdmin && role !== 'owner') throw new HTTPException(403, { message: 'Only revision admins can accept or reject revisions' });
  return c.json({ ok: true });
});

revisionRoutes.post('/docs/:id/revisions/decide', async (c) => {
  const b = await projectBody(c);
  const check = () => {
    const { doc, revisionAdmin, role } = writeDocAccess(c, c.req.param('id'), 'editor');
    if (!revisionAdmin && role !== 'owner') throw new HTTPException(403, { message: 'Only revision admins can accept or reject revisions' });
    return doc;
  };
  const doc = check();
  const mode = b.mode === 'reject' ? 'reject' : 'accept';
  const changes = await withDoc(`doc:${doc.id}`, c.get('user'), (y) => {
    check();
    return applyRevisionDecision(y, mode, b.draftId || undefined);
  });
  return c.json({ ok: true, changes });
});
