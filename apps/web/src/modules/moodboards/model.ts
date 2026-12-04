import { useEffect, useMemo, useReducer, useRef } from 'react';
import type { Doc } from 'yjs';
import { operationId, type Replica } from '@inkwell/shared/kernel';
import { moodSources, projectMoodBoards } from '@inkwell/shared/modules/moodboards';
import type { ScheduleSource } from '@inkwell/shared/modules/shooting-schedule';
import { type DocConnection, sourceReady, useDoc } from '../../kernel/sync/index.js';
import { useProjectDocuments } from '../../lib/projectDocuments.js';
import { useStore } from '../../lib/store.js';

let replica: Replica | undefined;
const fieldReceipts = new WeakMap<Doc, Map<string, number>>();

export function moodReceipt(doc: Doc | null | undefined, opId: string) {
  return doc ? fieldReceipts.get(doc)?.get(opId) : undefined;
}

export function moodReplica() {
  if (replica) return replica;
  const key = 'inkwell:moodboards-replica';
  let writer = String(crypto.randomUUID()), clock = 0;
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (operationId(value?.writer) && Number.isSafeInteger(value.clock) && value.clock >= 0) {
      writer = value.writer;
      clock = value.clock;
    }
  } catch { /* The session can still edit without local storage. */ }
  replica = { writer, clock, persist(writer, clock) {
    try { localStorage.setItem(key, JSON.stringify({ writer, clock })); } catch { /* Keep the in-memory clock. */ }
  } };
  return replica;
}

export function mayEditMood(conn: DocConnection | null) {
  const state = useStore.getState();
  const role = state.projects.find(project => project.id === state.projectId)?.role;
  const offlineReady = Boolean(conn?.cachedSync && conn.localLoaded && (conn.state === 'offline' || conn.state === 'connecting'));
  const syncedGeneration = Boolean(conn?.hasSynced || offlineReady);
  return !!conn && conn.name === 'project:' + state.projectId && !conn.readOnly && conn.state !== 'readonly' &&
    !conn.replacedBy && syncedGeneration && sourceReady(conn, true) && (role === 'owner' || role === 'editor');
}

function recordReceipts(doc: Doc, projection: ReturnType<typeof projectMoodBoards>) {
  let receipts = fieldReceipts.get(doc);
  if (!receipts) fieldReceipts.set(doc, receipts = new Map());
  const now = Date.now();
  for (const row of [...projection.byBoard.values(), ...projection.byCard.values(), ...projection.byLink.values()]) {
    for (const versions of row.fields.values()) {
      for (const op of versions) {
        if (!receipts.has(op.operationId)) receipts.set(op.operationId, now);
      }
    }
  }
}

export function useMoodBoards(projectId: string | null, loadSources = false) {
  const expected = projectId ? 'project:' + projectId : null;
  const rawConn = useDoc(expected);
  const conn = expected && rawConn?.name === expected ? rawConn : null;
  const rawDoc = conn?.ydoc ?? null;
  const [version, refresh] = useReducer(value => value + 1, 0);
  useEffect(() => {
    if (!rawDoc) return;
    rawDoc.on('update', refresh);
    refresh();
    return () => { rawDoc.off('update', refresh); };
  }, [rawDoc]);
  const project = useStore(state => state.projects.find(item => item.id === projectId));
  const ids = useMemo(() => new Set(loadSources ? project?.documents.filter(item => item.kind === 'script').map(item => item.id) : []),
    [loadSources, project?.documents]);
  const loaded = useProjectDocuments(false, ids);
  const ready = sourceReady(conn, Boolean(conn?.cachedSync));
  const liveDoc = rawDoc && ready && !conn?.replacedBy ? rawDoc : null;
  const sources = useMemo(() => {
    if (!liveDoc || !loadSources || !project) return undefined;
    const scripts = new Map<string, ScheduleSource>();
    const loadingScripts = new Set<string>(ids);
    for (const item of loaded) {
      if (sourceReady(item.conn, Boolean(item.conn?.cachedSync)) && item.script) {
        scripts.set(item.doc.id, { name: item.doc.name, script: item.script });
        loadingScripts.delete(item.doc.id);
      }
    }
    return moodSources(liveDoc, scripts, true, loadingScripts);
  }, [liveDoc, version, loadSources, project, loaded, ids]);
  const liveProjection = useMemo(() => {
    if (!liveDoc) return undefined;
    const projected = projectMoodBoards(liveDoc, sources?.resolve);
    recordReceipts(liveDoc, projected);
    return projected;
  }, [liveDoc, version, sources]);
  const retained = useRef<{ projectId: string; doc: Doc; projection: ReturnType<typeof projectMoodBoards> } | null>(null);
  if (!projectId || !conn || conn.state === 'denied' || conn.state === 'error' || retained.current?.projectId !== projectId) {
    retained.current = null;
  }
  if (projectId && liveDoc && liveProjection) {
    retained.current = { projectId, doc: liveDoc, projection: liveProjection };
  }
  const projection = liveProjection ?? retained.current?.projection;
  const displayDoc = liveDoc ?? retained.current?.doc ?? null;
  return {
    conn,
    doc: liveDoc,
    displayDoc,
    sourceReady: Boolean(liveDoc),
    projection,
    sources,
  };
}
