import { useEffect, useReducer } from 'react';
import { projectSchedule } from '@inkwell/shared/modules/shooting-schedule';
import { useDoc } from '../../kernel/sync/index.js';
import { useStore } from '../../lib/store.js';
import { openSchedule } from './navigation.js';

export default function SchedulePanel() {
  const project = useStore(s => s.projectId);
  const conn = useDoc(project ? 'project:' + project : null);
  const [, refresh] = useReducer(n => n + 1, 0);
  useEffect(() => {
    if (!conn) return;
    conn.ydoc.on('update', refresh);
    return () => { conn.ydoc.off('update', refresh); };
  }, [conn]);
  const boards = conn ? projectSchedule(conn.ydoc).boards : [];
  return <section aria-label="Schedule sidebar">
    <button className="btn" onClick={() => openSchedule()}>Open Shooting Schedule</button>
    <ul>{boards.map(board => <li key={board.id}><button className="btn" onClick={() => openSchedule(board.id)}>{board.name}</button></li>)}</ul>
  </section>;
}
