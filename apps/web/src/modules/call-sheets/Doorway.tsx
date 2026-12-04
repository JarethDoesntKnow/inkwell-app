import { useEffect, useState } from 'react';
import { createCallSheet } from '@inkwell/shared/modules/call-sheets';
import type { ShootDay } from '@inkwell/shared/modules/shooting-schedule';
import { useDoc } from '../../kernel/sync/index.js';
import { useStore } from '../../lib/store.js';
import { mayEdit, sheetReplica } from './model.js';
import { openSheet } from './navigation.js';
import { sheetGesture } from './history.js';

const dayActions = new Map<string, Set<() => void>>();
export const createFromOpenDay = (id: string) => dayActions.get(id)?.values().next().value?.();

export default function Doorway({ docId, context }: { docId: string; context?: unknown }) {
  const project = useStore(state => state.projectId);
  const conn = useDoc(project ? 'project:' + project : null);
  const [error, setError] = useState('');
  const day = context as ShootDay | undefined;
  const allowed = !!day?.live && day.id === docId && mayEdit(conn);
  function create() {
    if (!day?.live || !conn || !mayEdit(conn)) return;
    try {
      const id = crypto.randomUUID();
      sheetGesture(conn.ydoc, id, origin => createCallSheet(conn.ydoc, sheetReplica(), day, origin, id));
      openSheet(id);
    } catch (error) { setError((error as Error).message); }
  }
  useEffect(() => {
    if (!allowed) return;
    let actions = dayActions.get(docId);
    if (!actions) dayActions.set(docId, actions = new Set());
    actions.add(create);
    return () => { actions.delete(create); if (!actions.size) dayActions.delete(docId); };
  });
  return allowed && <><button className="btn" onClick={create}>Create call sheet</button>{error && <p role="alert">{error}</p>}</>;
}
