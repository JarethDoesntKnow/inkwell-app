import type { Hono, Handler } from 'hono';
import { requireUser, type Env } from '../../auth.js';
import type { ServerRegistries, ServerServices } from './api.js';
import { services as defaultServices } from './services.js';
import { createShareService } from './shares.js';

const mounted = new WeakSet<Hono<Env>>();
const routeKey = (method: string, path: string) => `${method} ${path.replace(/:[^/]+/g, ':')}`;
const concretePath = /^\/(?:[\w.-]+|:[a-zA-Z][\w]*)(?:\/(?:[\w.-]+|:[a-zA-Z][\w]*))*$/;

export function mountModules(
  app: Hono<Env>, registries: ServerRegistries, services: ServerServices = defaultServices,
  reserved?: Hono<Env>,
): void {
  if (mounted.has(app)) throw new Error('Module routes already mounted on this application');
  const shares = createShareService(services, registries.shares);
  const publicShares = Object.freeze({ resolve: shares.resolve, mediaProject: shares.mediaProject });
  const keys = new Set([...app.routes, ...(reserved?.routes ?? [])].map(route => routeKey(route.method, route.path)));
  const pending: { method: string; path: string; handler: Handler<Env> }[] = [];
  for (const spec of registries.routes.list()) {
    for (const group of spec.groups) {
      const { base, access } = group;
      if (base !== (access === 'public' ? '/api/public' : '/api')) throw new Error(`${spec.id}: invalid route group`);
      const routes = group.access === 'public' ? group.routes(publicShares) : group.routes(shares);
      for (const route of routes.routes) {
        const path = base + route.path;
        if (route.method === 'ALL' || !concretePath.test(route.path) || (access === 'authenticated' && (path === '/api/public' || path.startsWith('/api/public/')))) {
          throw new Error(`${spec.id}: invalid module route ${route.method} ${path}`);
        }
        const key = routeKey(route.method, path);
        if (keys.has(key) || keys.has(routeKey('ALL', path))) throw new Error(`${spec.id}: duplicate route ${route.method} ${path}`);
        keys.add(key);
        const handler: Handler<Env> = access === 'public' ? route.handler : async (c, next) => {
          await requireUser(c, async () => {});
          return route.handler(c, next);
        };
        pending.push({ method: route.method, path, handler });
      }
    }
  }
  for (const { method, path, handler } of pending) app.on(method, path, handler);
  mounted.add(app);
}
