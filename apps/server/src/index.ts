import { foreignRequest } from './origin.js';
import { Hono } from 'hono';
import { getPath } from 'hono/utils/url';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { HTTPException } from 'hono/http-exception';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Server } from 'node:http';
import { config } from './config.js';
import { publicAccessRoutes } from '#modules/access';
import { withUser, type Env } from './auth.js';
import { authRoutes } from './routes/auth.js';
import { createAdminRoutes, groupRoutes } from '#modules/admin';
import { projectRoutes } from './routes/projects.js';
import { attachCollab, hocuspocus, installDocumentObserver } from './collab.js';
import { adminBackupRoutes, scheduleBackups } from '#modules/backups';
import { mountPublicPages } from './core/modules/publicPages.js';
import { defaultServerModules, registerModules } from './bootstrap/modules.js';

import { createMessageObserver } from '#modules/collaboration-messages';
import { notify } from '#modules/notifications';

export { createLocalProfileSession } from './kernel/auth/localProfile.js';

installDocumentObserver(createMessageObserver(notify));

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));

export const app = new Hono<Env>({
  getPath(request) {
    const path = getPath(request);
    const normalized = path.replace(/\/{2,}/g, '/').replace(/\/$/, '');
    return normalized.startsWith('/api/public/') ? normalized : path;
  },
});

app.onError((err, c) => {
  if (err instanceof HTTPException) return c.json({ error: err.message || 'Error' }, err.status);
  console.error(err);
  return c.json({ error: 'Internal server error' }, 500);
});

/**
 * Changes only from this app's own pages: a request that changes something and
 * says it comes from another site (Origin, or the browser's Sec-Fetch-Site) is
 * refused, whatever cookies it carries. Requests without those headers (scripts,
 * the API from a terminal) are unaffected.
 */
app.use('/api/*', async (c, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) return next();
  // the same rule as collaboration WebSocket upgrades (origin.ts)
  const foreign = foreignRequest(c.req.header('origin'), c.req.header('sec-fetch-site'), c.req.url);
  if (foreign) return c.json({ error: 'This request came from another site and was refused.' }, 403);
  return next();
});
app.use('/api/*', withUser);
app.get('/api/health', (c) => c.json({ ok: true, version: '0.1.0', docs: hocuspocus.getDocumentsCount(), connections: hocuspocus.getConnectionsCount() }));
app.route('/api', publicAccessRoutes);
const builtIns = new Hono<Env>();
builtIns.route('/api', authRoutes);
builtIns.route('/api/admin', createAdminRoutes(adminBackupRoutes));
builtIns.route('/api/groups', groupRoutes);
builtIns.route('/api', projectRoutes);
registerModules(app, builtIns);
app.route('/', builtIns);

// Courier Prime (OFL) for the editor and client-side PDF export
const fontDir = join(dirname(require.resolve('@inkwell/shared/package.json')), 'fonts');
app.get('/fonts/:file', (c) => {
  const f = c.req.param('file');
  if (!/^[\w-]+\.(ttf(?:\.gz)?|txt)$/.test(f)) return c.notFound();
  const p = join(fontDir, f);
  if (!existsSync(p)) return c.notFound();
  return new Response(readFileSync(p), { headers: { 'content-type': f.endsWith('.ttf') ? 'font/ttf' : f.endsWith('.gz') ? 'application/gzip' : 'text/plain', 'cache-control': 'public, max-age=31536000, immutable' } });
});

// Hunspell dictionaries for in-app spellcheck
const DICTS = ['en', 'es', 'fr', 'de', 'it', 'pt'];
app.get('/dict/:file', (c) => {
  const m = c.req.param('file').match(/^([a-z]{2})\.(aff|dic)$/);
  if (!m || !DICTS.includes(m[1])) return c.notFound();
  try {
    const dir = dirname(require.resolve(`dictionary-${m[1]}`));
    return new Response(readFileSync(join(dir, `index.${m[2]}`)), { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=604800' } });
  } catch {
    return c.notFound();
  }
});

// Built web app (production)
const webDist = config.webDist || [resolve(here, '../../web/dist'), resolve(here, '../web'), resolve(process.cwd(), 'apps/web/dist')].find((p) => existsSync(join(p, 'index.html'))) || '';
if (webDist) {
  const index = () => readFileSync(join(webDist, 'index.html'), 'utf8');
  mountPublicPages(app, defaultServerModules().publicPages.list(), index);
  app.use('/*', serveStatic({ root: webDist }));
  app.get('*', (c) => {
    if (c.req.path.startsWith('/api/')) return c.json({ error: 'Not found' }, 404);
    return c.html(index());
  });
}

export function start(port = config.port) {
  const server = serve({ fetch: app.fetch, port, hostname: config.host }, (info) => {
    console.log(`Inkwell listening on http://localhost:${info.port}${webDist ? '' : ' (API only; run the web dev server for the UI)'}`);
  }) as unknown as Server;
  attachCollab(server);
  scheduleBackups();
  const shutdown = async () => {
    hocuspocus.flushPendingStores();
    setTimeout(() => process.exit(0), 300);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  return server;
}

if (process.argv[1] && /index\.(ts|js)$/.test(process.argv[1])) start();
