import { useEffect, useMemo, useReducer } from 'react';
import { canonicalJson, operationId, type Replica } from '@inkwell/shared/kernel';
import { projectCallSheets } from '@inkwell/shared/modules/call-sheets';
import { field, projectSchedule, readScheduleRegisters, type ScheduleSource } from '@inkwell/shared/modules/shooting-schedule';
import { sourceReady, useDoc, type DocConnection } from '../../kernel/sync/index.js';
import { useProjectDocuments } from '../../lib/projectDocuments.js';
import { useStore } from '../../lib/store.js';

const storage = 'inkwell:callsheets-replica';
let local: Replica | undefined;
export function sheetReplica() {
  if (local) return local;
  let writer = crypto.randomUUID(), clock = 0;
  try {
    const saved = JSON.parse(localStorage.getItem(storage) ?? 'null');
    if (operationId(saved?.writer) && Number.isSafeInteger(saved?.clock) && saved.clock >= 0) {
      writer = saved.writer;
      clock = saved.clock;
    }
  } catch { /* Local storage may be disabled. */ }
  local = { writer, clock, persist(writer, clock) {
    try { localStorage.setItem(storage, JSON.stringify({ writer, clock })); } catch { /* Continue in this session. */ }
  } };
  return local;
}

export function mayEdit(conn: DocConnection | null) {
  const state = useStore.getState(), role = state.projects.find(project => project.id === state.projectId)?.role;
  return !!conn && conn.name === 'project:' + state.projectId && !conn.readOnly && !conn.replacedBy && conn.wasAuthenticated &&
    conn.state !== 'denied' && conn.state !== 'error' && (role === 'owner' || role === 'editor');
}

export function useCallSheets(projectId: string | null) {
  const conn = useDoc(projectId ? 'project:' + projectId : null);
  const doc = conn?.ydoc;
  const [version, refresh] = useReducer(n => n + 1, 0);
  useEffect(() => {
    if (!doc) return;
    doc.on('update', refresh);
    refresh();
    return () => { doc.off('update', refresh); };
  }, [doc]);
  const projection = useMemo(() => doc ? projectCallSheets(doc) : undefined, [doc, version]);
  return { conn, doc, projection, version };
}

export function useDaySources(projectId: string | null, conn: DocConnection | null, version: number, dayId?: string) {
  const doc = conn?.ydoc;
  const documents = useStore(s => s.projects.find(p => p.id === projectId)?.documents);
  const scriptIds = useMemo(() => {
    if (!doc || !dayId) return new Set<string>();
    const regs = readScheduleRegisters(doc).maps;
    const schedule = field(regs.get('scDays')!, dayId, 'scheduleId');
    const links = regs.get('scScheduleScripts')!;
    return new Set([...links.keys()].flatMap(id => {
      const script = field<string>(links, id, 'docId');
      return script && field(links, id, 'exists') === true && field(links, id, 'scheduleId') === schedule ? [script] : [];
    }));
  }, [dayId, doc, version]);
  const loaded = useProjectDocuments(false, scriptIds);
  const catalogReady = sourceReady(conn);
  return useMemo(() => {
    if (!doc || !dayId || !catalogReady || !documents) return { checking: true };
    const sources = new Map<string, ScheduleSource>();
    const active = new Map(loaded.map(entry => [entry.doc.id, entry]));
    for (const id of scriptIds) {
      const document = documents?.find(item => item.id === id && item.kind === 'script');
      const entry = active.get(id);
      if (document && (!sourceReady(entry?.conn) || !entry?.script)) return { checking: true };
      sources.set(id, document ? { name: document.name, script: entry?.script ?? undefined } :
        { name: 'Unavailable script', gone: true });
    }
    const schedule = projectSchedule(doc, sources);
    const day = schedule.days.find(day => day.id === dayId && day.live);
    const versions = (map: string, id: string) => [...(schedule.registers.get(map)?.get(id)?.values() ?? [])]
      .flatMap(field => field.map(operation => operation.operationId)).sort();
    const dayVersion = day && canonicalJson([versions('scDays', dayId),
      day.strips.map(strip => versions('scStrips', strip.id))]);
    return { checking: false, day, dayVersion };
  }, [doc, dayId, scriptIds, documents, loaded, catalogReady]);
}
