import { useEffect } from 'react';
import type { Replica } from '@inkwell/shared/kernel';
import { operationId } from '@inkwell/shared/kernel';
import type { ScheduleSource } from '@inkwell/shared/modules/shooting-schedule';
import { sourceReady, useDoc, type DocConnection } from '../../kernel/sync/index.js';
import { useModel } from '../../kernel/document/useModel.js';
import { useStore } from '../../lib/store.js';

const STORAGE_KEY = 'inkwell:schedule-replica';
let activeReplica: Replica | undefined;
export function scheduleReplica() {
  if (activeReplica) return activeReplica;
  let writer = crypto.randomUUID(), clock = 0;
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    if (operationId(raw?.writer) && Number.isSafeInteger(raw?.clock) && raw.clock >= 0) {
      writer = raw.writer;
      clock = raw.clock;
    }
  } catch { /* Storage is optional for this session. */ }
  activeReplica = {
    writer, clock,
    persist(writer, clock) {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ writer, clock })); } catch { /* Storage is unavailable. */ }
    },
  };
  return activeReplica;
}

export function mayEditSchedule(conn: DocConnection | null) {
  const state = useStore.getState();
  const role = state.projects.find(project => project.id === state.projectId)?.role;
  return !!conn && conn.name === 'project:' + state.projectId && !conn.readOnly && !conn.replacedBy &&
    (role === 'owner' || role === 'editor') && conn.wasAuthenticated && conn.state !== 'denied' && conn.state !== 'error';
}

export function ScheduleScript({ id, name, onSource }: {
  id: string; name: string; onSource(id: string, state: ScheduleSource | null): void;
}) {
  const conn = useModel(useDoc('doc:' + id));
  const script = sourceReady(conn, true) ? conn?.script : undefined;
  useEffect(() => { onSource(id, { name, script: script ?? undefined }); }, [id, name, script, onSource]);
  useEffect(() => () => onSource(id, null), [id, onSource]);
  return null;
}
