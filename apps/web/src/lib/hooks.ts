import type React from 'react';
import { useEffect, useState, useSyncExternalStore } from 'react';
import * as Y from 'yjs';
import { type ScriptMeta } from '@inkwell/shared/kernel';
import { readMeta, writeMeta } from '@inkwell/shared/kernel';
import { type DocConnection } from '../kernel/sync/connections.js';


export function useMeta(ydoc: Y.Doc | null | undefined): [ScriptMeta | null, (p: Partial<ScriptMeta>) => void] {
  const [meta, setMeta] = useState<ScriptMeta | null>(() => (ydoc ? readMeta(ydoc) : null));
  useEffect(() => {
    if (!ydoc) return;
    const m = ydoc.getMap('meta');
    const upd = () => setMeta(readMeta(ydoc));
    upd();
    m.observe(upd);
    return () => m.unobserve(upd);
  }, [ydoc]);
  return [meta, (p) => ydoc && writeMeta(ydoc, p)];
}

/** Subscribe to any Y type and return its JSON snapshot. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function useYJson<T>(type: Y.AbstractType<any> | null | undefined, fallback: T): T {
  const [v, setV] = useState<T>(() => (type ? (type.toJSON() as T) : fallback));
  useEffect(() => {
    if (!type) return;
    const upd = () => setV(type.toJSON() as T);
    upd();
    type.observeDeep(upd);
    return () => type.unobserveDeep(upd);
  }, [type]);
  return v;
}

export function useAwareness(conn: DocConnection | null) {
  return useSyncExternalStore(
    (cb) => {
      if (!conn) return () => undefined;
      const aw = conn.awareness;
      aw.on('change', cb);
      return () => aw.off('change', cb);
    },
    () => (conn ? awarenessSnapshot(conn) : EMPTY),
  );
}
const EMPTY: { clientId: number; user?: { name: string; color: string; id: string } }[] = [];
const snapCache = new WeakMap<object, { key: string; v: typeof EMPTY }>();
function awarenessSnapshot(conn: DocConnection) {
  const states = conn.awareness.getStates();
  const arr = [...states.entries()].map(([clientId, s]) => ({ clientId, user: (s as { user?: { name: string; color: string; id: string } }).user }));
  const key = JSON.stringify(arr);
  const c = snapCache.get(conn);
  if (c && c.key === key) return c.v;
  snapCache.set(conn, { key, v: arr });
  return arr;
}

export function useMediaQuery(q: string) {
  return useSyncExternalStore(
    (cb) => {
      const m = matchMedia(q);
      m.addEventListener('change', cb);
      return () => m.removeEventListener('change', cb);
    },
    () => matchMedia(q).matches,
  );
}

/** CSS zoom factor that fits an element of `contentPx` width into the observed container. */
export function useFitZoom(ref: React.RefObject<HTMLElement | null>, contentPx: number, pad = 48, minimum = 0.3) {
  const [fit, setFit] = useState(1);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const w = el.clientWidth;
      setFit(w > 0 ? Math.max(minimum, Math.min(1, (w - pad) / contentPx)) : 1);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, contentPx, pad, minimum]);
  return fit;
}
