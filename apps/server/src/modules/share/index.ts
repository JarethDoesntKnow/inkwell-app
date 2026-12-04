import { writeUser } from '../../auth.js';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { privateShareHeaders } from '../../core/modules/api.js';
import type { Env, ServerModule, ServerServices, ShareService } from '../../core/modules/api.js';
import { readObject } from '../../body.js';
import { shareMigration } from './migration.js';

function managementRoutes(shares: ShareService, { projectAccess }: ServerServices) {
  const manage = new Hono<Env>();
  manage.get('/projects/:id/share-links', (c) => {
    const { project } = projectAccess(c.req.param('id'), c.get('user'), c.get('session'), 'editor');
    return c.json({ links: shares.list(project.id) });
  });
  manage.post('/projects/:id/share-links', async (c) => {
    const body = await readObject(c);
    const user = writeUser(c);
    const { project } = projectAccess(c.req.param('id'), user, c.get('session'), 'editor');
    const link = shares.create(project.id, user.id, body);
    return c.json({ link });
  });
  manage.delete('/projects/:id/share-links/:token', (c) => {
    const { project } = projectAccess(c.req.param('id'), writeUser(c), c.get('session'), 'editor');
    shares.revoke(project.id, c.req.param('token'));
    return c.json({ ok: true });
  });
  return manage;
}

function publicRoutes(shares: Pick<ShareService, 'resolve'>) {
  const view = new Hono();
  view.get('/share/:token', async (c) => {
    for (const [name, value] of Object.entries(privateShareHeaders)) c.header(name, value);
    try {
      return c.json(await shares.resolve(c.req.param('token')));
    } catch (error) {
      if (error instanceof HTTPException && error.status === 404) return c.json({ error: error.message }, 404);
      throw error;
    }
  });
  return view;
}

export const module: ServerModule = {
  id: 'share',
  register(api) {
    api.modules.add({ id: 'share', label: 'Share' });
    api.migrations.add(shareMigration);
    api.publicPages.add({ id: 'share.public', path: '/share/:token', headers: privateShareHeaders });
    api.routes.add({
      id: 'share.routes',
      groups: [
        { base: '/api/public', access: 'public', routes: publicRoutes },
        { base: '/api', access: 'authenticated', routes: shares => managementRoutes(shares, api.services) },
      ],
    });
  },
};
