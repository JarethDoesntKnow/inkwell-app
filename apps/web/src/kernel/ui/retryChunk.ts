let retrySeq = 0;
const MANAGED_LOADER = Symbol('inkwell.chunkLoader');
const failedUrls = new WeakMap<object, string>();

/** Extract a same-origin chunk URL from a browser dynamic import failure. */
export function extractFailedChunkUrl(error: unknown): string | null {
  const match = String(error).match(/https?:\/\/[^\s'"]+/);
  if (!match) return null;
  try {
    const parsed = new URL(match[0], location.href);
    if (parsed.origin !== location.origin) return null;
    parsed.searchParams.delete('retry');
    return parsed.href;
  } catch {
    return null;
  }
}

/** Retry a Vite chunk URL reported by a failed lazy import. */
export async function retryChunk(input: URL) {
  if (input.origin !== location.origin) throw new Error('Chunk URL must be same-origin');
  const url = new URL(input.href);
  url.searchParams.set('retry', `${Date.now()}-${++retrySeq}`);
  return import(/* @vite-ignore */ url.href);
}

/** True when a loader was created with `chunkLoader` and handles its own cache-busting retry. */
export function isChunkLoader(fn: unknown): boolean {
  return typeof fn === 'function' && MANAGED_LOADER in fn;
}

/**
 * Wrap a static dynamic `import('./chunk.js')` and export selector so that if the
 * browser caches a failed chunk fetch, a subsequent retry busts the module-map URL
 * and re-runs `select` on the freshly fetched module namespace.
 */
export function chunkLoader<M, T>(load: () => Promise<M>, select: (mod: M) => T): () => Promise<T> {
  const fn = async (): Promise<T> => {
    if (import.meta.env.PROD) return select(await load());
    try {
      const failed = failedUrls.get(load);
      const mod = failed
        ? (await retryChunk(new URL(failed, location.href))) as M
        : await load();
      failedUrls.delete(load);
      return select(mod);
    } catch (error) {
      const url = extractFailedChunkUrl(error);
      if (url) failedUrls.set(load, url);
      throw error;
    }
  };
  Object.defineProperty(fn, MANAGED_LOADER, { value: true });
  return fn;
}
