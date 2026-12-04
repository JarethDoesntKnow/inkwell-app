import { useEffect, useMemo, useReducer, useRef } from 'react';
import { operationId, type Replica } from '@inkwell/shared/kernel';
import type { Doc } from 'yjs';
import { projectContacts } from '@inkwell/shared/modules/contacts';
import { sourceReady, useDoc, type DocConnection } from '../../kernel/sync/index.js';
import { useStore } from '../../lib/store.js';

let local: Replica | undefined;
const fieldReceipts = new WeakMap<Doc, Map<string, number>>();

export function contactReceipt(doc: Doc, operationId: string) {
  return fieldReceipts.get(doc)?.get(operationId);
}
export function contactReplica() {
  if (local) return local;
  const key = 'inkwell:contacts-replica';
  let writer = crypto.randomUUID(), clock = 0;
  try {
    const state = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (operationId(state?.writer) && Number.isSafeInteger(state?.clock) && state.clock >= 0) {
      writer = state.writer;
      clock = state.clock;
    }
  } catch { /* The session can still edit without local storage. */ }
  local = { writer, clock, persist(writer, clock) {
    try { localStorage.setItem(key, JSON.stringify({ writer, clock })); } catch { /* Keep the in-memory clock. */ }
  } };
  return local;
}

export function mayEditContacts(conn: DocConnection | null) {
  const state = useStore.getState();
  const role = state.projects.find(project => project.id === state.projectId)?.role;
  const offlineReady = Boolean(conn?.cachedSync && conn.localLoaded && (conn.state === 'offline' || conn.state === 'connecting'));
  const syncedGeneration = Boolean(conn?.hasSynced || offlineReady);
  return !!conn && conn.name === 'project:' + state.projectId && !conn.readOnly && conn.state !== 'readonly' &&
    !conn.replacedBy && syncedGeneration && sourceReady(conn, true) && (role === 'owner' || role === 'editor');
}

export function useContacts(projectId: string | null) {
  const expected = projectId ? 'project:' + projectId : null;
  const rawConn = useDoc(expected);
  const conn = expected && rawConn?.name === expected ? rawConn : null;
  const doc = conn?.ydoc;
  const [version, refresh] = useReducer(value => value + 1, 0);
  useEffect(() => {
    if (!doc) return;
    doc.on('update', refresh);
    refresh();
    return () => { doc.off('update', refresh); };
  }, [doc]);
  const ready = sourceReady(conn, Boolean(conn?.cachedSync));
  const liveDirectory = useMemo(() => {
    if (!doc || !ready || conn?.replacedBy) return undefined;
    const projection = projectContacts(doc);
    let receipts = fieldReceipts.get(doc);
    if (!receipts) fieldReceipts.set(doc, receipts = new Map());
    const time = Date.now();
    for (const person of projection.people) for (const versions of person.fields.values()) for (const operation of versions) {
      if (!receipts.has(operation.operationId)) receipts.set(operation.operationId, time);
    }
    return projection;
  }, [doc, version, ready, conn?.replacedBy]);
  const retained = useRef<{ projectId: string; directory: ReturnType<typeof projectContacts> } | null>(null);
  if (!projectId || !conn || conn.state === 'denied' || conn.state === 'error' || retained.current?.projectId !== projectId) {
    retained.current = null;
  }
  if (projectId && liveDirectory) {
    retained.current = { projectId, directory: liveDirectory };
  }
  const directory = liveDirectory ?? retained.current?.directory;
  return { conn, doc, directory };
}
