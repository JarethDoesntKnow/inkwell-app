import { afterEach, describe, expect, test, vi } from 'vitest';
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
  cachedSync: boolean;
  replacedBy: FakeConn | null;
  script?: unknown;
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
    cachedSync: opts.cachedSync ?? false,
    replacedBy: opts.replacedBy ?? null,
    script: opts.script,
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
  projectId: 'proj-A' as string | null,
  projects: [
    { id: 'proj-A', role: 'owner', documents: [] as { id: string; name: string; kind: string }[] },
    { id: 'proj-B', role: 'owner', documents: [] as { id: string; name: string; kind: string }[] },
  ],
};

vi.mock('../src/kernel/sync/connections.js', () => ({
  acquire: (name: string) => {
    const c = registry.get(name);
    if (!c) throw new Error('Missing fake conn: ' + name);
    return c;
  },
  peek: (name: string) => registry.get(name),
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
  useStore: Object.assign(
    (selector?: (s: typeof storeState) => unknown) => (selector ? selector(storeState) : storeState),
    { getState: () => storeState },
  ),
}));

vi.mock('../src/kernel/document/useModel.js', () => ({
  useModel: <T,>(conn: T) => conn,
}));

// Multi-instance React hook harness so two independent split panes can run through the real useDoc simultaneously
interface Instance {
  hookSlots: unknown[];
  effectSlots: { deps: unknown[] | undefined; fn: () => void | (() => void); cleanup?: () => void }[];
  pendingEffects: (() => void)[];
  dirty: boolean;
}
let activeInstance: Instance | null = null;
let hookIdx = 0;
let effectIdx = 0;

function createInstance(): Instance {
  return { hookSlots: [], effectSlots: [], pendingEffects: [], dirty: false };
}

vi.mock('react', async importOriginal => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useState: <T,>(init: T | (() => T)): [T, (v: T) => void] => {
      const inst = activeInstance!;
      const i = hookIdx++;
      if (!(i in inst.hookSlots)) inst.hookSlots[i] = typeof init === 'function' ? (init as () => T)() : init;
      return [inst.hookSlots[i] as T, (v: T) => { if (!Object.is(inst.hookSlots[i], v)) { inst.hookSlots[i] = v; inst.dirty = true; } }];
    },
    useReducer: <T,>(reducer: (s: T, a?: unknown) => T, init: T): [T, () => void] => {
      const inst = activeInstance!;
      const i = hookIdx++;
      if (!(i in inst.hookSlots)) inst.hookSlots[i] = init;
      return [inst.hookSlots[i] as T, () => { inst.hookSlots[i] = reducer(inst.hookSlots[i] as T); inst.dirty = true; }];
    },
    useRef: <T,>(init: T): { current: T } => {
      const inst = activeInstance!;
      const i = hookIdx++;
      if (!(i in inst.hookSlots)) inst.hookSlots[i] = { current: init };
      return inst.hookSlots[i] as { current: T };
    },
    useMemo: <T,>(fn: () => T, deps?: unknown[]): T => {
      const inst = activeInstance!;
      const i = hookIdx++;
      const prev = inst.hookSlots[i] as { deps: unknown[] | undefined; value: T } | undefined;
      const changed = !prev || !deps || !prev.deps || deps.some((d, j) => !Object.is(d, prev.deps![j]));
      if (changed) {
        const value = fn();
        inst.hookSlots[i] = { deps, value };
        return value;
      }
      return prev.value;
    },
    useEffect: (fn: () => void | (() => void), deps?: unknown[]) => {
      const inst = activeInstance!;
      const i = effectIdx++;
      const prev = inst.effectSlots[i];
      const changed = !prev || !deps || !prev.deps || deps.some((d, j) => !Object.is(d, prev.deps![j]));
      if (changed) {
        inst.effectSlots[i] = { deps, fn, cleanup: prev?.cleanup };
        inst.pendingEffects.push(() => {
          inst.effectSlots[i].cleanup?.();
          const c = inst.effectSlots[i].fn();
          inst.effectSlots[i].cleanup = typeof c === 'function' ? c : undefined;
        });
      }
    },
  };
});

const instances: Instance[] = [];
function mount(): Instance {
  const inst = createInstance();
  instances.push(inst);
  return inst;
}
function renderOnce<T>(inst: Instance, fn: () => T): T {
  activeInstance = inst;
  inst.dirty = false;
  hookIdx = 0;
  effectIdx = 0;
  try { return fn(); } finally { activeInstance = null; }
}
function flush(inst: Instance) {
  while (inst.pendingEffects.length) {
    const run = inst.pendingEffects.shift()!;
    run();
  }
}
function renderAndFlush<T>(inst: Instance, fn: () => T): T {
  let out = renderOnce(inst, fn);
  for (let i = 0; i < 10; i++) {
    flush(inst);
    if (!inst.dirty) break;
    out = renderOnce(inst, fn);
  }
  return out;
}

const { mayEditContacts, useContacts } = await import('../src/modules/contacts/model.js');
const { contactsEditBlockReason } = await import('../src/modules/contacts/View.js');
const { target: contactsHistoryTarget } = await import('../src/modules/contacts/history.js');
const { useCallSheets } = await import('../src/modules/call-sheets/model.js');
const { useShots } = await import('../src/modules/shot-list/data.js');
const { useStoryboard } = await import('../src/modules/storyboard/data.js');

afterEach(() => {
  for (const inst of instances) {
    for (const e of inst.effectSlots) e?.cleanup?.();
  }
  instances.length = 0;
  for (const c of registry.values()) {
    if (!c.ydoc.isDestroyed) c.ydoc.destroy();
  }
  registry.clear();
  storeState.projectId = 'proj-A';
});

describe('qa6cc Fix 1: edits never target a discarded or unsynced replacement document', () => {
  test('replacement connection (authenticated but unsynced) returns live doc2 (not destroyed doc1) and blocks edits & undo', () => {
    const conn1 = makeConn('project:proj-A', {
      state: 'synced', localLoaded: true, wasAuthenticated: true, hasSynced: true, cachedSync: true,
    });
    addContactRecord(conn1.ydoc, { writer: 'seed', clock: 0 }, 'ctPeople', { displayName: 'Original Alice' });
    registry.set('project:proj-A', conn1);

    const pane = mount();
    const initial = renderAndFlush(pane, () => useContacts('proj-A'));
    expect(initial.doc).toBe(conn1.ydoc);
    expect(mayEditContacts(initial.conn)).toBe(true);

    // Acquire undo target on conn1 before replacement
    const histTarget = contactsHistoryTarget({
      projectId: 'proj-A', docId: null, canEdit: true, payload: {}, activeTab: null,
    } as never);
    expect(histTarget).not.toBeNull();

    // Archive restore triggers replacement: conn1 -> conn2 (authenticated, NOT yet synced!)
    const conn2 = makeConn('project:proj-A', {
      state: 'syncing', localLoaded: true, wasAuthenticated: true, hasSynced: false, cachedSync: false,
    });
    conn1.replacedBy = conn2;
    registry.set('project:proj-A', conn2);
    conn1.emit();
    conn1.ydoc.destroy();

    const duringSync = renderAndFlush(pane, () => useContacts('proj-A'));
    // Must NEVER return destroyed conn1.ydoc
    expect(duringSync.conn).toBe(conn2);
    expect(duringSync.doc).toBe(conn2.ydoc);
    expect(duringSync.doc).not.toBe(conn1.ydoc);
    // Display retains previous directory, but editing and history undo MUST be blocked!
    expect(duringSync.directory?.people.map(p => p.displayName)).toEqual(['Original Alice']);
    expect(mayEditContacts(duringSync.conn)).toBe(false);
    expect(contactsEditBlockReason(true, duringSync.conn, duringSync.doc)).toBeTruthy();
    expect(histTarget?.canUndo()).toBe(false);

    // Once conn2 syncs with restored contacts, editing resumes on conn2.ydoc
    addContactRecord(conn2.ydoc, { writer: 'restore', clock: 1 }, 'ctPeople', { displayName: 'Restored Bob' });
    conn2.state = 'synced';
    conn2.hasSynced = true;
    conn2.cachedSync = true;
    conn2.emit();

    const afterSync = renderAndFlush(pane, () => useContacts('proj-A'));
    expect(afterSync.doc).toBe(conn2.ydoc);
    expect(afterSync.directory?.people.map(p => p.displayName)).toEqual(['Restored Bob']);
    expect(mayEditContacts(afterSync.conn)).toBe(true);
    expect(contactsEditBlockReason(true, afterSync.conn, afterSync.doc)).toBeUndefined();
  });

  test('BUG PROBE (Fix 1 / offline-before-first-sync): replacement connection that authenticates then goes offline BEFORE ever syncing must NOT treat empty doc as synced/editable', () => {
    const conn1 = makeConn('project:proj-A', {
      state: 'synced', localLoaded: true, wasAuthenticated: true, hasSynced: true, cachedSync: true,
    });
    addContactRecord(conn1.ydoc, { writer: 'seed', clock: 0 }, 'ctPeople', { displayName: 'Original Alice' });
    registry.set('project:proj-A', conn1);

    const pane = mount();
    renderAndFlush(pane, () => useContacts('proj-A'));

    // Replacement connection conn2 authenticates and its new empty IDB finishes (localLoaded=true),
    // then the network drops (state='offline') BEFORE onSynced ever arrives!
    // hasSynced=false, cachedSync=false!
    const conn2 = makeConn('project:proj-A', {
      state: 'offline', localLoaded: true, wasAuthenticated: true, hasSynced: false, cachedSync: false,
    });
    conn1.replacedBy = conn2;
    registry.set('project:proj-A', conn2);
    conn1.emit();
    conn1.ydoc.destroy();

    const result = renderAndFlush(pane, () => useContacts('proj-A'));
    // conn2 NEVER synced from the server (neither hasSynced nor cachedSync is true)!
    // Allowing edits on an empty unsynced replacement doc lets user think directory is empty and write blind!
    expect(mayEditContacts(result.conn)).toBe(false);
  });

  test('regression: offline editing works after sync -> offline -> reload (cachedSync + localLoaded + offline)', () => {
    const offlineReloaded = makeConn('project:proj-A', {
      state: 'offline', localLoaded: true, wasAuthenticated: false, hasSynced: false, cachedSync: true,
    });
    addContactRecord(offlineReloaded.ydoc, { writer: 'cached', clock: 0 }, 'ctPeople', { displayName: 'Cached Carol' });
    registry.set('project:proj-A', offlineReloaded);

    const pane = mount();
    const res = renderAndFlush(pane, () => useContacts('proj-A'));
    expect(res.doc).toBe(offlineReloaded.ydoc);
    expect(res.directory?.people.map(p => p.displayName)).toEqual(['Cached Carol']);
    expect(mayEditContacts(res.conn)).toBe(true);
    expect(contactsEditBlockReason(true, res.conn, res.doc)).toBeUndefined();
  });
});

describe('qa6cc Fix 2: cross-project isolation through real useDoc', () => {
  test('quick project switches A -> B -> A never return A under B on any render (with or without flushing effects)', () => {
    const connA = makeConn('project:proj-A', {
      state: 'synced', localLoaded: true, wasAuthenticated: true, hasSynced: true, cachedSync: true,
    });
    const connB = makeConn('project:proj-B', {
      state: 'synced', localLoaded: true, wasAuthenticated: true, hasSynced: true, cachedSync: true,
    });
    addContactRecord(connA.ydoc, { writer: 'a', clock: 0 }, 'ctPeople', { displayName: 'SENTINEL_PROJECT_A' });
    addContactRecord(connB.ydoc, { writer: 'b', clock: 0 }, 'ctPeople', { displayName: 'SENTINEL_PROJECT_B' });
    registry.set('project:proj-A', connA);
    registry.set('project:proj-B', connB);

    const pane = mount();
    const onA = renderAndFlush(pane, () => useContacts('proj-A'));
    expect(onA.directory?.people.map(p => p.displayName)).toEqual(['SENTINEL_PROJECT_A']);

    // Switch A -> B: check FIRST render BEFORE effects run!
    storeState.projectId = 'proj-B';
    const firstRenderB = renderOnce(pane, () => useContacts('proj-B'));
    expect(firstRenderB.conn).toBeNull();
    expect(firstRenderB.doc).toBeUndefined();
    expect(firstRenderB.directory).toBeUndefined();
    expect(mayEditContacts(firstRenderB.conn)).toBe(false);

    // Quick bounce B -> A BEFORE B's effect even runs!
    storeState.projectId = 'proj-A';
    const bounceA = renderAndFlush(pane, () => useContacts('proj-A'));
    expect(bounceA.conn).toBe(connA);
    expect(bounceA.directory?.people.map(p => p.displayName)).toEqual(['SENTINEL_PROJECT_A']);

    // Full A -> B -> A with effects flushed on every step
    storeState.projectId = 'proj-B';
    const firstB2 = renderOnce(pane, () => useContacts('proj-B'));
    expect(firstB2.directory).toBeUndefined();
    const settledB = renderAndFlush(pane, () => useContacts('proj-B'));
    expect(settledB.conn).toBe(connB);
    expect(settledB.doc).toBe(connB.ydoc);
    expect(settledB.directory?.people.map(p => p.displayName)).toEqual(['SENTINEL_PROJECT_B']);

    storeState.projectId = 'proj-A';
    const firstA2 = renderOnce(pane, () => useContacts('proj-A'));
    expect(firstA2.conn).toBeNull();
    expect(firstA2.directory).toBeUndefined();
    const settledA2 = renderAndFlush(pane, () => useContacts('proj-A'));
    expect(settledA2.conn).toBe(connA);
    expect(settledA2.directory?.people.map(p => p.displayName)).toEqual(['SENTINEL_PROJECT_A']);
  });

  test('switching projects while offline never leaks project A contacts into synced or unsynced project B', () => {
    const connA = makeConn('project:proj-A', {
      state: 'offline', localLoaded: true, wasAuthenticated: false, hasSynced: false, cachedSync: true,
    });
    const connBUnsynced = makeConn('project:proj-B', {
      state: 'offline', localLoaded: true, wasAuthenticated: false, hasSynced: false, cachedSync: false,
    });
    addContactRecord(connA.ydoc, { writer: 'a', clock: 0 }, 'ctPeople', { displayName: 'OFFLINE_SECRET_A' });
    registry.set('project:proj-A', connA);
    registry.set('project:proj-B', connBUnsynced);

    const pane = mount();
    const onA = renderAndFlush(pane, () => useContacts('proj-A'));
    expect(onA.directory?.people.map(p => p.displayName)).toEqual(['OFFLINE_SECRET_A']);
    expect(mayEditContacts(onA.conn)).toBe(true);

    // Switch to offline unsynced project B
    storeState.projectId = 'proj-B';
    const firstB = renderOnce(pane, () => useContacts('proj-B'));
    expect(firstB.directory).toBeUndefined();
    const settledB = renderAndFlush(pane, () => useContacts('proj-B'));
    expect(settledB.conn).toBe(connBUnsynced);
    expect(settledB.directory).toBeUndefined();
    expect(mayEditContacts(settledB.conn)).toBe(false);

    // Now test switching to an offline PREVIOUSLY-SYNCED project B
    connBUnsynced.cachedSync = true;
    addContactRecord(connBUnsynced.ydoc, { writer: 'b', clock: 0 }, 'ctPeople', { displayName: 'OFFLINE_CACHED_B' });
    connBUnsynced.emit();
    const cachedB = renderAndFlush(pane, () => useContacts('proj-B'));
    expect(cachedB.directory?.people.map(p => p.displayName)).toEqual(['OFFLINE_CACHED_B']);
    expect(mayEditContacts(cachedB.conn)).toBe(true);
  });

  test('split panes open for two projects simultaneously stay strictly isolated through real useDoc', () => {
    const connA = makeConn('project:proj-A', {
      state: 'synced', localLoaded: true, wasAuthenticated: true, hasSynced: true, cachedSync: true,
    });
    const connB = makeConn('project:proj-B', {
      state: 'synced', localLoaded: true, wasAuthenticated: true, hasSynced: true, cachedSync: true,
    });
    addContactRecord(connA.ydoc, { writer: 'a', clock: 0 }, 'ctPeople', { displayName: 'SPLIT_PANE_A' });
    addContactRecord(connB.ydoc, { writer: 'b', clock: 0 }, 'ctPeople', { displayName: 'SPLIT_PANE_B' });
    registry.set('project:proj-A', connA);
    registry.set('project:proj-B', connB);

    const paneA = mount();
    const paneB = mount();

    storeState.projectId = 'proj-A';
    const resA = renderAndFlush(paneA, () => useContacts('proj-A'));
    const resB = renderAndFlush(paneB, () => useContacts('proj-B'));

    expect(resA.doc).toBe(connA.ydoc);
    expect(resA.directory?.people.map(p => p.displayName)).toEqual(['SPLIT_PANE_A']);
    expect(resB.doc).toBe(connB.ydoc);
    expect(resB.directory?.people.map(p => p.displayName)).toEqual(['SPLIT_PANE_B']);

    // Only the active project's pane may edit; cross-project writes are rejected
    expect(mayEditContacts(resA.conn)).toBe(true);
    expect(mayEditContacts(resB.conn)).toBe(false);

    // Switch active project to proj-B
    storeState.projectId = 'proj-B';
    expect(mayEditContacts(resA.conn)).toBe(false);
    expect(mayEditContacts(resB.conn)).toBe(true);
  });

  test('other project-scoped hooks (useCallSheets, useShots, useStoryboard) never leak project A doc on first render of project B', () => {
    const connA = makeConn('project:proj-A', { state: 'synced', localLoaded: true, wasAuthenticated: true, hasSynced: true, cachedSync: true });
    const connB = makeConn('project:proj-B', { state: 'synced', localLoaded: true, wasAuthenticated: true, hasSynced: true, cachedSync: true });
    const scriptDoc = makeConn('doc:s1', { state: 'synced', localLoaded: true, wasAuthenticated: true, hasSynced: true, cachedSync: true });
    registry.set('project:proj-A', connA);
    registry.set('project:proj-B', connB);
    registry.set('doc:s1', scriptDoc);

    const csInst = mount();
    expect(renderAndFlush(csInst, () => useCallSheets('proj-A')).doc).toBe(connA.ydoc);
    expect(renderOnce(csInst, () => useCallSheets('proj-B')).doc).toBeUndefined();

    const shotInst = mount();
    expect(renderAndFlush(shotInst, () => useShots('proj-A', 's1')).project).toBe(connA);
    expect(renderOnce(shotInst, () => useShots('proj-B', 's1')).project).toBeNull();

    const sbInst = mount();
    expect(renderAndFlush(sbInst, () => useStoryboard('proj-A', 's1')).project).toBe(connA);
    expect(renderOnce(sbInst, () => useStoryboard('proj-B', 's1')).project).toBeNull();
  });
});
