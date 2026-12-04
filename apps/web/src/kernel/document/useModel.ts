import { useEffect, useReducer } from 'react';
import type { DocConnection } from '../sync/connections.js';

/** Re-render when the derived screenplay model changes (debounced). */
export function useModel(conn: DocConnection | null) {
  const [, force] = useReducer((x: number) => x + 1, 0);
  useEffect(() => {
    if (!conn) return;
    const off = conn.onModel(force);
    const t = setTimeout(force, 50);
    return () => {
      off();
      clearTimeout(t);
    };
  }, [conn]);
  return conn;
}
