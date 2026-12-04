import { useMemo, useSyncExternalStore } from 'react';
import { graphBacklinks, graphLineBacklinks, type GraphNode, type ProjectGraph } from '@inkwell/shared/extensions';
import { acquire, latestConnection, release, type DocConnection } from '../../kernel/sync/connections.js';
import { useStore } from '../../lib/store.js';
import type { WebRegistries } from '../modules/api.js';
import { useModules } from '../modules/context.js';
import { buildGraphSnapshot } from './snapshot.js';
import { graphKinds } from './registry.js';
import type { GraphContributor } from './contracts.js';

type Builder = Awaited<ReturnType<GraphContributor['load']>>;
type Connection = { current: DocConnection; dispose(): void };

interface GraphSnapshot {
  graph: ProjectGraph;
  neighbors: Map<string, Set<string>>;
  lines: ReturnType<typeof graphLineBacklinks>;
  byId: Map<string, GraphNode>;
  ready: boolean;
  error?: unknown;
}
const empty: GraphSnapshot = {
  graph: { nodes: [], edges: [] }, neighbors: new Map(), lines: new Map(), byId: new Map(), ready: false,
};
const idle = { subscribe: () => () => {}, snapshot: () => empty };

function ready(conn: DocConnection) {
  return conn.localLoaded || conn.state === 'synced' || conn.state === 'readonly';
}

function watch(name: string, invalidate: () => void, onAttach?: (conn: DocConnection) => void) {
  const connection: Connection = { current: latestConnection(acquire(name)), dispose };
  let cleanup = attach();
  function attach() {
    const conn = connection.current;
    const off = conn.on(() => {
      if (conn.replacedBy) {
        cleanup.forEach(fn => fn());
        connection.current = latestConnection(conn);
        cleanup = attach();
      }
      invalidate();
    });
    onAttach?.(conn);
    return [off, conn.onModel(invalidate)];
  }
  function dispose() {
    cleanup.forEach(fn => fn());
    release(name);
  }
  return connection;
}


function createProjectGraph(projectId: string, registries: WebRegistries) {
  const listeners = new Set<() => void>();
  const kinds = graphKinds(registries);
  let snapshot = empty;
  let stop: (() => void) | undefined;

  function start() {
    let disposed = false;
    let pending = false;
    let builders: Builder[] | undefined;
    let moduleSubscriptions: (() => void)[] = [];
    const documents = new Map<string, Connection>();
    const project = watch(`project:${projectId}`, invalidate, refreshModules);
    function refreshModules(conn: DocConnection) {
      moduleSubscriptions.forEach(off => off());
      moduleSubscriptions = builders?.flatMap(builder => builder.subscribe?.(conn.ydoc, invalidate) ?? []) ?? [];
    }
    function docs() {
      const summary = useStore.getState().projects.find(p => p.id === projectId);
      return (summary?.documents ?? []).filter(doc => doc.kind === 'script' || doc.kind === 'notes');
    }
    function updateDocs() {
      const next = docs();
      const ids = new Set(next.map(doc => doc.id));
      for (const [id, connection] of documents) {
        if (!ids.has(id)) { connection.dispose(); documents.delete(id); }
      }
      for (const doc of next) {
        if (!documents.has(doc.id)) documents.set(doc.id, watch(`doc:${doc.id}`, invalidate));
      }
      invalidate();
    }
    function publish(value: GraphSnapshot) {
      snapshot = value;
      listeners.forEach(listener => listener());
    }
    function invalidate() {
      if (disposed || pending) return;
      pending = true;
      queueMicrotask(() => {
        pending = false;
        if (disposed || !builders) return;
        const conn = project.current;
        const expected = docs();
        try {
          const graph = buildGraphSnapshot({
            project: conn.ydoc,
            characters: [],
            locations: [],
            documents: expected.flatMap(doc => {
              const source = documents.get(doc.id)?.current;
              if (!source || !ready(source)) return [];
              return [{ id: doc.id, name: doc.name, kind: doc.kind,
                script: doc.kind === 'script' ? source.script : null,
                markdown: doc.kind === 'notes' ? source.ydoc.getText('md').toString() : undefined }];
            }),
          }, builders, kinds);
          publish({
            graph, neighbors: graphBacklinks(graph), lines: graphLineBacklinks(graph), byId: new Map(graph.nodes.map(node => [node.id, node])),
            ready: ready(conn) && expected.every(doc => {
              const source = documents.get(doc.id)?.current;
              return !!source && ready(source);
            }),
          });
        } catch (error) {
          publish({ ...empty, error });
        }
      });
    }
    updateDocs();
    const unsubscribe = useStore.subscribe((state, previous) => {
      if (state.projects !== previous.projects) updateDocs();
    });
    void Promise.all(registries.graphContributors.list().map(spec => spec.load())).then(loaded => {
      if (disposed) return;
      builders = loaded;
      refreshModules(project.current);
      invalidate();
    }).catch(error => {
      if (!disposed) publish({ ...empty, error });
    });
    return () => {
      disposed = true;
      unsubscribe();
      project.dispose();
      moduleSubscriptions.forEach(off => off());
      documents.forEach(connection => connection.dispose());
      snapshot = empty;
    };
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      stop ??= start();
      return () => {
        listeners.delete(listener);
        if (!listeners.size) { stop?.(); stop = undefined; }
      };
    },
    snapshot: () => snapshot,
  };
}

const services = new WeakMap<WebRegistries, Map<string, ReturnType<typeof createProjectGraph>>>();
function serviceFor(registries: WebRegistries, projectId: string) {
  let projects = services.get(registries);
  if (!projects) { projects = new Map(); services.set(registries, projects); }
  let service = projects.get(projectId);
  if (!service) { service = createProjectGraph(projectId, registries); projects.set(projectId, service); }
  return service;
}

export function useProjectGraph() {
  const projectId = useStore(s => s.projectId);
  const registries = useModules();
  const service = useMemo(() => projectId ? serviceFor(registries, projectId) : idle, [registries, projectId]);
  return useSyncExternalStore(service.subscribe, service.snapshot);
}
