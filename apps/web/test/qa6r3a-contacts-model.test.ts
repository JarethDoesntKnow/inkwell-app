import { afterEach, expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { addContactRecord } from '@inkwell/shared/modules/contacts';

type Listener = () => void;
interface FakeConn {
  name: string;
  ydoc: Y.Doc;
  state: 'connecting' | 'syncing' | 'synced' | 'offline' | 'readonly' | 'denied' | 'error';
  readOnly: boolean;
  localLoaded: boolean;
  wasAuthenticated: boolean;
  hasSynced: boolean;
  replacedBy: FakeConn | null;
  listeners: Set<Listener>;
  on(l: Listener): () => void;
  emit(): void;
}

function makeConn(name: string, opts: Partial<FakeConn> = {}): FakeConn {
  const listeners = new Set<Listener>();
  return {
    name,
    ydoc: opts.ydoc ?? new Y.Doc(),
    state: opts.state ?? 'connecting',
    readOnly: opts.readOnly ?? false,
    localLoaded: opts.localLoaded ?? false,
    wasAuthenticated: opts.wasAuthenticated ?? false,
    hasSynced: opts.hasSynced ?? false,
    replacedBy: null,
    listeners,
    on(l: Listener) {
      listeners.add(l);
      return () => { listeners.delete(l); };
    },
    emit() {
      for (const l of listeners) l();
    },
  };
}

const registry = new Map<string, FakeConn>();
const storeState = {
  projectId: 'p1',
  projects: [
    { id: 'p1', role: 'owner' },
    { id: 'p2', role: 'owner' },
  ],
};

vi.mock('../src/kernel/sync/connections.js', () => ({
  acquire: (name: string) => {
    const c = registry.get(name);
    if (!c) throw new Error('Missing fake conn: ' + name);
    return c;
  },
  release: () => {},
  latestConnection: (c: FakeConn) => {
    let cur = c;
    while (cur.replacedBy) cur = cur.replacedBy;
    return cur;
  },
  sourceReady: (conn: FakeConn | null | undefined, cachedOffline = false) =>
    !!conn && !conn.replacedBy && conn.state !== 'denied' && conn.state !== 'error' &&
    (conn.hasSynced || (cachedOffline && conn.localLoaded && conn.state === 'offline')),
}));

vi.mock('../src/lib/store.js', () => ({
  useStore: { getState: () => storeState },
}));

let hooks: unknown[] = [];
let hookIdx = 0;
let pendingEffects: { idx: number; fn: () => void | (() => void) }[] = [];
let effectCleanups = new Map<number, () => void>();
let dirty = false;

vi.mock('react', () => ({
  useState: <T,>(init: T | (() => T)): [T, (v: T) => void] => {
    const i = hookIdx++;
    if (!(i in hooks)) hooks[i] = typeof init === 'function' ? (init as () => T)() : init;
    return [hooks[i] as T, (v: T) => { if (!Object.is(hooks[i], v)) { hooks[i] = v; dirty = true; } }];
  },
  useReducer: <T,>(reducer: (s: T, a?: unknown) => T, init: T): [T, () => void] => {
    const i = hookIdx++;
    if (!(i in hooks)) hooks[i] = init;
    return [hooks[i] as T, () => { hooks[i] = reducer(hooks[i] as T); dirty = true; }];
  },
  useRef: <T,>(init: T) => {
    const i = hookIdx++;
    if (!(i in hooks)) hooks[i] = { current: init };
    return hooks[i] as { current: T };
  },
  useMemo: <T,>(fn: () => T, deps?: unknown[]): T => {
    const i = hookIdx++;
    const prev = hooks[i] as { deps?: unknown[]; value: T } | undefined;
    const changed = !prev || !deps || !prev.deps || deps.some((d, j) => !Object.is(d, prev.deps![j]));
    if (changed) hooks[i] = { deps, value: fn() };
    return (hooks[i] as { value: T }).value;
  },
  useEffect: (fn: () => void | (() => void), deps?: unknown[]) => {
    const i = hookIdx++;
    const prev = hooks[i] as { deps?: unknown[] } | undefined;
    const changed = !prev || !deps || !prev.deps || deps.some((d, j) => !Object.is(d, prev.deps![j]));
    if (changed) {
      hooks[i] = { deps };
      pendingEffects.push({ idx: i, fn });
    }
  },
}));

const { mayEditContacts, useContacts } = await import('../src/modules/contacts/model.js');

function renderOnce(projectId: string | null) {
  hookIdx = 0;
  pendingEffects = [];
  dirty = false;
  return useContacts(projectId);
}

function flushEffects() {
  const queue = pendingEffects.splice(0);
  for (const { idx, fn } of queue) {
    effectCleanups.get(idx)?.();
    const cleanup = fn();
    if (cleanup) effectCleanups.set(idx, cleanup);
    else effectCleanups.delete(idx);
  }
}

function renderAndFlush(projectId: string | null) {
  let result = renderOnce(projectId);
  for (let guard = 0; guard < 10; guard++) {
    flushEffects();
    if (!dirty) break;
    result = renderOnce(projectId);
  }
  return result;
}

afterEach(() => {
  for (const cleanup of effectCleanups.values()) cleanup();
  effectCleanups.clear();
  for (const c of registry.values()) {
    try { c.ydoc.destroy(); } catch { /* already destroyed */ }
  }
  registry.clear();
  hooks = [];
  pendingEffects = [];
  dirty = false;
  storeState.projectId = 'p1';
});

test('BUG 1 (Critical Data Loss): across document replacement, Contacts must never allow edits into the old replaced document', () => {
  const doc1 = new Y.Doc();
  addContactRecord(doc1, { writer: 'seed', clock: 0 }, 'ctPeople', { displayName: 'Original Person' });
  const conn1 = makeConn('project:p1', {
    ydoc: doc1, state: 'synced', wasAuthenticated: true, hasSynced: true, localLoaded: true,
  });
  registry.set('project:p1', conn1);

  const initial = renderAndFlush('p1');
  expect(initial.doc).toBe(doc1);
  expect(initial.directory?.people.map(p => p.displayName)).toEqual(['Original Person']);
  expect(mayEditContacts(initial.conn as never)).toBe(true);

  // Archive restore replaces conn1 -> conn2 (authenticated, not yet synced), destroying doc1
  const doc2 = new Y.Doc();
  const conn2 = makeConn('project:p1', {
    ydoc: doc2, state: 'syncing', wasAuthenticated: true, hasSynced: false, localLoaded: false,
  });
  registry.set('project:p1', conn2);
  conn1.replacedBy = conn2;
  conn1.emit();
  doc1.destroy();

  const duringReplacement = renderAndFlush('p1');
  expect(duringReplacement.conn).toBe(conn2);
  const editable = mayEditContacts(duringReplacement.conn as never);
  if (editable) {
    expect(duringReplacement.doc).toBe(doc2);
  }
  expect(editable && duringReplacement.doc === doc1).toBe(false);
});

test('BUG 2a (Critical Privacy): switching projects must not render Project 1 contacts under Project 2 on initial switch', () => {
  const doc1 = new Y.Doc();
  addContactRecord(doc1, { writer: 'seed', clock: 0 }, 'ctPeople', {
    displayName: 'Project 1 Secret Contact', workPhone: '+1-555-SECRET-P1',
  });
  const conn1 = makeConn('project:p1', {
    ydoc: doc1, state: 'synced', wasAuthenticated: true, hasSynced: true, localLoaded: true,
  });
  const doc2 = new Y.Doc();
  const conn2 = makeConn('project:p2', {
    ydoc: doc2, state: 'connecting', wasAuthenticated: false, hasSynced: false, localLoaded: false,
  });
  registry.set('project:p1', conn1);
  registry.set('project:p2', conn2);

  renderAndFlush('p1');

  storeState.projectId = 'p2';
  const firstP2Render = renderOnce('p2');
  expect(firstP2Render.directory?.people.some(p => p.displayName === 'Project 1 Secret Contact')).toBeFalsy();
});

test('BUG 2b (Critical Privacy & Cross-Project Write Corruption): after switching to Project 2, retained ref stays poisoned with Project 1 directory and doc1 while conn2 is syncing, allowing edits into Project 1', () => {
  const doc1 = new Y.Doc();
  addContactRecord(doc1, { writer: 'seed', clock: 0 }, 'ctPeople', {
    displayName: 'Project 1 Secret Contact', workPhone: '+1-555-SECRET-P1',
  });
  const conn1 = makeConn('project:p1', {
    ydoc: doc1, state: 'synced', wasAuthenticated: true, hasSynced: true, localLoaded: true,
  });
  const doc2 = new Y.Doc();
  const conn2 = makeConn('project:p2', {
    ydoc: doc2, state: 'connecting', wasAuthenticated: false, hasSynced: false, localLoaded: false,
  });
  registry.set('project:p1', conn1);
  registry.set('project:p2', conn2);

  renderAndFlush('p1');

  // Switch active project to p2 and flush effects so useDoc moves to conn2 (still unsynced)
  storeState.projectId = 'p2';
  const settledP2 = renderAndFlush('p2');
  expect(settledP2.conn).toBe(conn2);
  // Even after useDoc switched to conn2, retained.current was poisoned with { projectId: 'p2', doc: doc1, directory: P1 }!
  expect(settledP2.directory?.people.some(p => p.displayName === 'Project 1 Secret Contact')).toBeFalsy();
  expect(settledP2.doc).not.toBe(doc1);

  // When conn2 authenticates before syncing, mayEditContacts(conn2) becomes true while doc is still doc1!
  conn2.wasAuthenticated = true;
  conn2.state = 'syncing';
  conn2.emit();
  const authedP2 = renderAndFlush('p2');
  expect(mayEditContacts(authedP2.conn as never) && authedP2.doc === doc1).toBe(false);
});
