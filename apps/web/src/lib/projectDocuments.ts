import { useEffect, useMemo, useState } from 'react';
import { useStore } from './store.js';
import { acquire, latestConnection, release, type DocConnection } from '../kernel/sync/connections.js';

const subscriptions = new Map<string, {
  connection: DocConnection;
  listeners: Set<() => void>;
  dispose: () => void;
}>();

function subscribeToProjectDocument(name: string, changed: () => void) {
  let subscription = subscriptions.get(name);
  if (!subscription) {
    let connection = latestConnection(acquire(name));
    const listeners = new Set<() => void>();
    const notify = () => listeners.forEach(listener => listener());
    let offModel: () => void;
    let offConnection: () => void;
    const attach = () => {
      offModel = connection.onModel(notify);
      offConnection = connection.on(() => {
        const latest = latestConnection(connection);
        if (latest !== connection) {
          offModel();
          offConnection();
          connection = latest;
          attach();
        }
        notify();
      });
    };
    attach();
    subscription = {
      get connection() { return connection; },
      listeners,
      dispose: () => {
        offModel();
        offConnection();
        release(name);
        subscriptions.delete(name);
      },
    };
    subscriptions.set(name, subscription);
  }
  subscription.listeners.add(changed);
  const active = subscription;
  return {
    get connection() { return active.connection; },
    unsubscribe: () => {
      active.listeners.delete(changed);
      if (!active.listeners.size) active.dispose();
    },
  };
}

/** A live subscription shared by project tools; no fixed delay or periodic rescans. */
export function useProjectDocuments(includeNotes = false, selectedIds?: ReadonlySet<string>) {
  const project = useStore((s) => s.projects.find((p) => p.id === s.projectId));
  const docs = useMemo(
    () => (project?.documents || []).filter(d => (!selectedIds || selectedIds.has(d.id)) &&
      (d.kind === 'script' || (includeNotes && d.kind === 'notes'))),
    [project?.documents, includeNotes, selectedIds],
  );
  const key = docs.map((d) => d.id).join(',');
  const [active, setActive] = useState<ReturnType<typeof subscribeToProjectDocument>[]>([]);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const names = key ? key.split(',').map((id) => `doc:${id}`) : [];
    const changed = () => setRevision((v) => v + 1);
    const active = names.map(name => subscribeToProjectDocument(name, changed));
    setActive(active);
    return () => active.forEach(subscription => subscription.unsubscribe());
  }, [key]);
  return useMemo(
    () => {
      const connections = new Map(active.map(({ connection }) => [connection.name, connection]));
      return docs.flatMap((doc) => {
        const conn = connections.get(`doc:${doc.id}`);
        if (!conn) return [];
        return [
          {
            doc,
            conn,
            ready: conn.localLoaded || ['synced', 'readonly'].includes(conn.state),
            script: doc.kind === 'script' ? conn.script : null,
            markdown: doc.kind === 'notes' ? conn.ydoc.getText('md').toString() : '',
          },
        ];
      });
    },
    [docs, active, revision],
  );
}
