import { useEffect, useReducer, useState } from 'react';
import { acquire, latestConnection, release, type DocConnection } from './connections.js';

/** Acquire a collaborative document for the lifetime of the component. */
export function useDoc(name: string | null): DocConnection | null {
  const [entry, setEntry] = useState<{ name: string; conn: DocConnection } | null>(null);
  useEffect(() => {
    if (!name) {
      setEntry(null);
      return;
    }
    const c = acquire(name);
    setEntry({ name, conn: latestConnection(c) });
    return () => {
      release(name);
      setEntry(null);
    };
  }, [name]);
  const matched = name && entry?.name === name ? latestConnection(entry.conn) : null;
  const live = matched && matched.name === name ? matched : null;
  const [, force] = useReducer((x: number) => x + 1, 0);
  useEffect(() => {
    if (!live || !name) return;
    const current = latestConnection(live);
    if (current !== live) {
      setEntry({ name, conn: current });
      return;
    }
    if (live !== entry?.conn) setEntry({ name, conn: live });
    // refused edits were dropped and the document reloaded in a fresh connection: follow it
    const sync = () => (live.replacedBy ? setEntry({ name, conn: latestConnection(live) }) : force());
    const off = live.on(sync);
    force();
    // the provider may have synced or been replaced between acquire and subscribe
    const t = setTimeout(sync, 300);
    return () => {
      off();
      clearTimeout(t);
    };
  }, [live, name]);
  return live;
}
