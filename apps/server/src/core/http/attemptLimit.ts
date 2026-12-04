import { getConnInfo } from '@hono/node-server/conninfo';
import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';

export const passwordWindowMs = 15 * 60_000;
const maxEntries = 10_000;

export function requestPeer(c: Context): string | undefined {
  const bindings = c.env?.server ?? c.env;
  if (!bindings?.incoming?.socket) return undefined;
  return getConnInfo(c).remote.address?.replace(/^::ffff:/i, '');
}

/** The peer address when it identifies a remote client. Tailscale Funnel and other local proxies connect over
 * loopback, so loopback means "unknown client" rather than one client to throttle. */
export function remotePeer(c: Context): string | undefined {
  const peer = requestPeer(c);
  return peer && peer !== '::1' && !peer.startsWith('127.') ? peer : undefined;
}

function tooManyAttempts() {
  return new HTTPException(429, { message: 'Too many attempts. Try again in a few minutes.' });
}

export function attemptLimit(limit: number, windowMs: number) {
  const entries = new Map<string, { count: number; expires: number }>();
  let nextSweep = 0;

  return {
    check(key: string) {
      const now = Date.now();
      if (now >= nextSweep) {
        nextSweep = now + windowMs;
        for (const [scope, entry] of entries) {
          if (entry.expires <= now) entries.delete(scope);
          else nextSweep = Math.min(nextSweep, entry.expires);
        }
      }
      const entry = entries.get(key);
      if (entry && entry.count >= limit) throw tooManyAttempts();
    },
    record(key: string) {
      const entry = entries.get(key);
      if (entry) {
        entry.count++;
      } else {
        // Evict the oldest scope instead of refusing everyone, so junk keys can't lock out real users.
        if (entries.size >= maxEntries) entries.delete(entries.keys().next().value!);
        const expires = Date.now() + windowMs;
        entries.set(key, { count: 1, expires });
        nextSweep = Math.min(nextSweep, expires);
      }
    },
    clear(key: string) {
      entries.delete(key);
    },
  };
}
