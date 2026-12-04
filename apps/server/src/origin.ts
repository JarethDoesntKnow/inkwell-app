import { config } from './config.js';

/** The origin of a URL, or '' when it has none. */
export const originOf = (url: string) => {
  try { const origin = new URL(url).origin; return origin === 'null' ? '' : origin; } catch { return ''; }
};

/**
 * The app's own origin: PUBLIC_URL when set (behind a proxy; proxy headers are
 * not trusted), otherwise the request's own scheme, host and port.
 */
export const appOrigin = (requestUrl: string) => originOf(config.publicUrl) || originOf(requestUrl);

/**
 * Whether a state-changing HTTP request or a collaboration WebSocket upgrade
 * comes from another site. A browser always sends Origin on both, so any Origin
 * other than exactly the app's origin (scheme, host and port; another port on the
 * same host is another site, though cookies are shared) is refused, as is a
 * Sec-Fetch-Site of cross-site. A request with no Origin did not come from a web
 * page (a terminal, a script, the server's own helpers), cannot ride on a
 * visitor's cookies, and is let through to authenticate as usual.
 */
export function foreignRequest(origin: string | undefined, fetchSite: string | undefined, requestUrl: string) {
  if (fetchSite === 'cross-site') return true;
  if (origin === undefined) return false;
  const allowed = appOrigin(requestUrl);
  return !allowed || origin !== allowed;
}
