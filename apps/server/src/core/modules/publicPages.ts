import { publicPathParams } from '@inkwell/shared/kernel';
import type { Hono } from 'hono';
import type { Contribution } from '@inkwell/shared/extensions';
import type { Env } from '../../auth.js';

export interface PublicPageContribution extends Contribution {
  path: string;
  headers: Readonly<Record<string, string>>;
}

export const privateShareHeaders = Object.freeze({
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow',
});

export function mountPublicPages(app: Hono<Env>, pages: readonly PublicPageContribution[], index: () => string) {
  app.use('*', async (c, next) => {
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') return next();
    const page = pages.find(({ path }) => publicPathParams(path, c.req.path));
    if (!page) return next();
    return c.html(index(), 200, page.headers);
  });
}
