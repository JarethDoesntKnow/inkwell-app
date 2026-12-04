import * as Y from 'yjs';
import { afterEach, expect, test, vi } from 'vitest';
import { addContactRecord } from '@inkwell/shared/modules/contacts';

interface FakeConn {
  name: string;
  ydoc: Y.Doc;
  state: 'connecting' | 'syncing' | 'synced' | 'readonly' | 'offline' | 'denied' | 'error';
  readOnly: boolean;
  wasAuthenticated: boolean;
  hasSynced: boolean;
  localLoaded: boolean;
  replacedBy: FakeConn | null;
}

let activeConn: FakeConn | null = null;
let storeState = {
  projectId: 'proj-a' as string | null,
  projects: [
    { id: 'proj-a', role: 'owner' },
    { id: 'proj-b', role: 'owner' },
  ],
};

vi.mock('../src/kernel/sync/index.js', () => ({
  useDoc: () => activeConn,
  sourceReady: (conn: FakeConn | null | undefined, cachedOffline = false) =>
    !!conn && !conn.replacedBy && conn.state !== 'denied' && conn.state !== 'error' &&
    (conn.hasSynced || (cachedOffline && conn.localLoaded && conn.state === 'offline')),
}));

vi.mock('../src/lib/store.js', () => ({
  useStore: { getState: () => storeState },
}));

let states: unknown[] = [];
let refs: { current: unknown }[] = [];
let memos: { deps: unknown[]; value: unknown }[] = [];
let effects: { deps: unknown[] | undefined; fn: () => void | (() => void); cleanup?: () => void }[] = [];
let stateIdx = 0;
let refIdx = 0;
let memoIdx = 0;
let effectIdx = 0;

vi.mock('react', () => ({
  useReducer: <T,>(reducer: (s: T, a?: unknown) => T, init: T): [T, () => void] => {
    const i = stateIdx++;
    if (!(i in states)) states[i] = init;
    return [states[i] as T, () => { states[i] = reducer(states[i] as T); }];
  },
  useRef: <T,>(init: T) => {
    const i = refIdx++;
    if (!(i in refs)) refs[i] = { current: init };
    return refs[i] as { current: T };
  },
  useMemo: <T,>(fn: () => T, deps: unknown[]) => {
    const i = memoIdx++;
    const prev = memos[i];
    if (!prev || deps.length !== prev.deps.length || deps.some((d, j) => !Object.is(d, prev.deps[j]))) {
      memos[i] = { deps, value: fn() };
    }
    return memos[i].value as T;
  },
  useEffect: (fn: () => void | (() => void), deps?: unknown[]) => {
    const i = effectIdx++;
    const prev = effects[i];
    const changed = !prev || !deps || !prev.deps || deps.some((d, j) => !Object.is(d, prev.deps![j]));
    if (changed) {
      prev?.cleanup?.();
      const cleanup = fn() || undefined;
      effects[i] = { deps, fn, cleanup };
    }
  },
}));

import { mayEditContacts, useContacts } from '../src/modules/contacts/model.js';

function renderHook(projectId: string | null) {
  stateIdx = 0;
  refIdx = 0;
  memoIdx = 0;
  effectIdx = 0;
  return useContacts(projectId);
}

afterEach(() => {
  for (const e of effects) e.cleanup?.();
  states = [];
  refs = [];
  memos = [];
  effects = [];
  activeConn = null;
  storeState = {
    projectId: 'proj-a',
    projects: [
      { id: 'proj-a', role: 'owner' },
      { id: 'proj-b', role: 'owner' },
    ],
  };
});

test('useContacts never exposes a replaced stale doc as writable while replacement connection is authenticated but not yet synced', () => {
  const doc1 = new Y.Doc();
  const doc2 = new Y.Doc();
  try {
    addContactRecord(doc1, { writer: 'w1', clock: 0 }, 'ctPeople', { displayName: 'Pre-Restore Person' });
    const conn1: FakeConn = {
      name: 'project:proj-a',
      ydoc: doc1,
      state: 'synced',
      readOnly: false,
      wasAuthenticated: true,
      hasSynced: true,
      localLoaded: true,
      replacedBy: null,
    };
    activeConn = conn1;
    const initial = renderHook('proj-a');
    expect(initial.doc).toBe(doc1);
    expect(initial.directory?.people.map(p => p.displayName)).toEqual(['Pre-Restore Person']);
    expect(mayEditContacts(initial.conn as never)).toBe(true);

    // Server triggers generation replacement (e.g. Contacts archive restore).
    // New connection conn2 has authenticated (onAuthenticated fired) but SyncStep2 has not completed yet (hasSynced: false).
    const conn2: FakeConn = {
      name: 'project:proj-a',
      ydoc: doc2,
      state: 'syncing',
      readOnly: false,
      wasAuthenticated: true,
      hasSynced: false,
      localLoaded: false,
      replacedBy: null,
    };
    conn1.replacedBy = conn2;
    activeConn = conn2;

    const midReplacement = renderHook('proj-a');
    // If useContacts returns the retained old doc1 while conn2 is still syncing,
    // Contacts MUST NOT allow editing (writable = canEdit && mayEditContacts(conn)) into the dead replaced doc1!
    const wouldWriteToDeadDoc = midReplacement.doc !== conn2.ydoc && mayEditContacts(midReplacement.conn as never);
    expect(wouldWriteToDeadDoc, 'Contacts must not allow writes to a retained replaced Y.Doc while the replacement connection is still syncing').toBe(false);
  } finally {
    doc1.destroy();
    doc2.destroy();
  }
});

test('useContacts clears retained directory when switching projects so Project A data never leaks into Project B', () => {
  const docA = new Y.Doc();
  const docB = new Y.Doc();
  try {
    addContactRecord(docA, { writer: 'w1', clock: 0 }, 'ctPeople', { displayName: 'Project A Secret Contact' });
    activeConn = {
      name: 'project:proj-a',
      ydoc: docA,
      state: 'synced',
      readOnly: false,
      wasAuthenticated: true,
      hasSynced: true,
      localLoaded: true,
      replacedBy: null,
    };
    const resA = renderHook('proj-a');
    expect(resA.directory?.people.map(p => p.displayName)).toEqual(['Project A Secret Contact']);

    // Switch to Project B before Project B finishes syncing
    storeState.projectId = 'proj-b';
    activeConn = {
      name: 'project:proj-b',
      ydoc: docB,
      state: 'connecting',
      readOnly: false,
      wasAuthenticated: false,
      hasSynced: false,
      localLoaded: false,
      replacedBy: null,
    };
    const resB = renderHook('proj-b');
    expect(resB.directory).toBeUndefined();
    expect(resB.doc).toBe(docB);
  } finally {
    docA.destroy();
    docB.destroy();
  }
});
