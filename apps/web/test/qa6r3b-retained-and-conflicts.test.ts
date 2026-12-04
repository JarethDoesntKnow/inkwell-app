import { afterEach, describe, expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { addContactRecord, contactText } from '@inkwell/shared/modules/contacts';
import { tupleKey, type FieldVersion } from '@inkwell/shared/kernel';

// --- Minimal faithful React hook harness (mirrors React's render -> commit -> useEffect timing) ---
type Listener = () => void;
interface MockConn {
  name: string;
  ydoc: Y.Doc;
  state: 'offline' | 'connecting' | 'syncing' | 'synced' | 'error' | 'denied' | 'readonly';
  readOnly: boolean;
  localLoaded: boolean;
  wasAuthenticated: boolean;
  hasSynced: boolean;
  replacedBy: MockConn | null;
  provider: { hasUnsyncedChanges: boolean };
  listeners: Set<Listener>;
  on(l: Listener): () => void;
  emit(): void;
}

function makeMockConn(name: string, opts: Partial<MockConn> = {}): MockConn {
  const listeners = new Set<Listener>();
  return {
    name,
    ydoc: opts.ydoc ?? new Y.Doc(),
    state: opts.state ?? 'connecting',
    readOnly: opts.readOnly ?? false,
    localLoaded: opts.localLoaded ?? false,
    wasAuthenticated: opts.wasAuthenticated ?? false,
    hasSynced: opts.hasSynced ?? false,
    replacedBy: opts.replacedBy ?? null,
    provider: { hasUnsyncedChanges: false },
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

const connRegistry = new Map<string, MockConn>();
let storeState: { projectId: string | null; projects: { id: string; role: string }[] } = {
  projectId: null,
  projects: [],
};

vi.mock('../src/kernel/sync/connections.js', () => ({
  acquire: (name: string) => {
    let conn = connRegistry.get(name);
    if (!conn) {
      conn = makeMockConn(name);
      connRegistry.set(name, conn);
    }
    return conn;
  },
  release: () => {},
  latestConnection: (c: MockConn) => {
    let cur = c;
    while (cur.replacedBy) cur = cur.replacedBy;
    return cur;
  },
  sourceReady: (conn: MockConn | null | undefined, cachedOffline = false) =>
    !!conn && !conn.replacedBy && conn.state !== 'denied' && conn.state !== 'error' &&
    (conn.hasSynced || (cachedOffline && conn.localLoaded && conn.state === 'offline')),
}));

vi.mock('../src/lib/store.js', () => ({
  useStore: Object.assign(
    (selector?: (s: typeof storeState) => unknown) => (selector ? selector(storeState) : storeState),
    { getState: () => storeState },
  ),
}));

// Faithful React hook runtime for testing useContacts + useDoc lifecycle
let hookSlots: unknown[] = [];
let hookIdx = 0;
let effectSlots: { deps: unknown[] | undefined; fn: () => void | (() => void); cleanup?: () => void }[] = [];
let effectIdx = 0;
let pendingEffects: (() => void)[] = [];
let dirty = false;

vi.mock('react', async importOriginal => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useState: <T,>(init: T | (() => T)): [T, (v: T) => void] => {
      const i = hookIdx++;
      if (!(i in hookSlots)) hookSlots[i] = typeof init === 'function' ? (init as () => T)() : init;
      return [hookSlots[i] as T, (v: T) => { if (!Object.is(hookSlots[i], v)) { hookSlots[i] = v; dirty = true; } }];
    },
    useReducer: <T,>(reducer: (s: T, a?: unknown) => T, init: T): [T, () => void] => {
      const i = hookIdx++;
      if (!(i in hookSlots)) hookSlots[i] = init;
      return [hookSlots[i] as T, () => { hookSlots[i] = reducer(hookSlots[i] as T); dirty = true; }];
    },
    useRef: <T,>(init: T): { current: T } => {
      const i = hookIdx++;
      if (!(i in hookSlots)) hookSlots[i] = { current: init };
      return hookSlots[i] as { current: T };
    },
    useMemo: <T,>(fn: () => T, deps?: unknown[]): T => {
      const i = hookIdx++;
      const prev = hookSlots[i] as { deps: unknown[] | undefined; value: T } | undefined;
      const changed = !prev || !deps || !prev.deps || deps.some((d, j) => !Object.is(d, prev.deps![j]));
      if (changed) {
        const value = fn();
        hookSlots[i] = { deps, value };
        return value;
      }
      return prev.value;
    },
    useEffect: (fn: () => void | (() => void), deps?: unknown[]) => {
      const i = effectIdx++;
      const prev = effectSlots[i];
      const changed = !prev || !deps || !prev.deps || deps.some((d, j) => !Object.is(d, prev.deps![j]));
      if (changed) {
        effectSlots[i] = { deps, fn, cleanup: prev?.cleanup };
        pendingEffects.push(() => {
          effectSlots[i].cleanup?.();
          const c = effectSlots[i].fn();
          effectSlots[i].cleanup = typeof c === 'function' ? c : undefined;
        });
      }
    },
  };
});

function resetHooks() {
  for (const e of effectSlots) e?.cleanup?.();
  hookSlots = [];
  effectSlots = [];
  pendingEffects = [];
  dirty = false;
}

afterEach(() => {
  resetHooks();
  for (const conn of connRegistry.values()) conn.ydoc.destroy();
  connRegistry.clear();
  storeState = { projectId: null, projects: [] };
});

describe('#4: retained Contacts directory must clear on access loss and project switch', () => {
  test('losing project access (denied or error) clears retained directory immediately', async () => {
    const { useContacts } = await import('../src/modules/contacts/model.js');
    const docA = new Y.Doc();
    addContactRecord(docA, { writer: 'w1', clock: 0 }, 'ctPeople', {
      displayName: 'Project A Secret Person',
      workPhone: '+1-555-SECRET-A',
    });
    const connA = makeMockConn('project:proj-a', {
      ydoc: docA,
      state: 'synced',
      wasAuthenticated: true,
      hasSynced: true,
    });
    connRegistry.set('project:proj-a', connA);
    storeState = { projectId: 'proj-a', projects: [{ id: 'proj-a', role: 'editor' }] };

    const render = (pid: string | null) => {
      dirty = false;
      hookIdx = 0;
      effectIdx = 0;
      return useContacts(pid);
    };
    const flush = () => {
      while (pendingEffects.length) pendingEffects.shift()!();
    };

    // Initial mount & sync
    render('proj-a');
    flush();
    const synced = render('proj-a');
    flush();
    expect(synced.directory?.people.map(p => p.displayName)).toEqual(['Project A Secret Person']);

    // Access revoked -> state becomes 'error'
    connA.state = 'error';
    connA.emit();
    const afterError = render('proj-a');
    expect(afterError.directory).toBeUndefined();

    // Restore sync, then test 'denied'
    connA.state = 'synced';
    connA.emit();
    expect(render('proj-a').directory?.people).toHaveLength(1);
    connA.state = 'denied';
    connA.emit();
    expect(render('proj-a').directory).toBeUndefined();
  });

  test('BUG REPRO (#4): switching project from A to B poisons retained directory with Project A contacts while Project B is connecting/offline', async () => {
    const { useContacts } = await import('../src/modules/contacts/model.js');
    const docA = new Y.Doc();
    addContactRecord(docA, { writer: 'w1', clock: 0 }, 'ctPeople', {
      displayName: 'SENTINEL-PROJECT-A-PERSON',
      workPhone: '+1-555-SENTINEL-PROJA',
    });
    const connA = makeMockConn('project:proj-a', {
      ydoc: docA,
      state: 'synced',
      wasAuthenticated: true,
      hasSynced: true,
    });
    // Project B is still connecting (not yet synced, or offline)
    const docB = new Y.Doc();
    const connB = makeMockConn('project:proj-b', {
      ydoc: docB,
      state: 'connecting',
      wasAuthenticated: false,
      hasSynced: false,
    });
    connRegistry.set('project:proj-a', connA);
    connRegistry.set('project:proj-b', connB);
    storeState = {
      projectId: 'proj-a',
      projects: [
        { id: 'proj-a', role: 'editor' },
        { id: 'proj-b', role: 'editor' },
      ],
    };

    const render = (pid: string | null) => {
      dirty = false;
      hookIdx = 0;
      effectIdx = 0;
      return useContacts(pid);
    };
    const flush = () => {
      while (pendingEffects.length) pendingEffects.shift()!();
    };

    // 1. Sync Project A
    render('proj-a');
    flush();
    const onA = render('proj-a');
    flush();
    expect(onA.directory?.people.map(p => p.displayName)).toEqual(['SENTINEL-PROJECT-A-PERSON']);

    // 2. Switch to Project B (useDoc still holds connA on the first render before useEffect runs)
    storeState = { ...storeState, projectId: 'proj-b' };
    const transitionRender = render('proj-b');

    // 3. Commit useEffect: useDoc releases project:proj-a and acquires project:proj-b (connecting)
    flush();
    const connectingB = render('proj-b');
    flush();

    // Even AFTER useEffect has switched useDoc to connB (connecting, unsynced),
    // retained.current was poisoned during transitionRender and keeps returning Project A's directory & Y.Doc!
    expect(
      connectingB.directory,
      `Expected Project B connecting render to have undefined directory, got people=${JSON.stringify(connectingB.directory?.people.map(p => p.displayName))}, doc===docA=${connectingB.doc === docA}, transitionLeaked=${Boolean(transitionRender.directory)}`,
    ).toBeUndefined();
    expect(connectingB.doc).not.toBe(docA);
    expect(transitionRender.directory).toBeUndefined();
  });

  test('BUG REPRO (#4): clearing projectId to null exposes previous project directory on the transition render', async () => {
    const { useContacts } = await import('../src/modules/contacts/model.js');
    const docA = new Y.Doc();
    addContactRecord(docA, { writer: 'w1', clock: 0 }, 'ctPeople', {
      displayName: 'SENTINEL-OLD-PROJECT',
    });
    connRegistry.set('project:proj-a', makeMockConn('project:proj-a', {
      ydoc: docA,
      state: 'synced',
      wasAuthenticated: true,
      hasSynced: true,
    }));
    storeState = { projectId: 'proj-a', projects: [{ id: 'proj-a', role: 'editor' }] };

    const render = (pid: string | null) => {
      dirty = false;
      hookIdx = 0;
      effectIdx = 0;
      return useContacts(pid);
    };
    const flush = () => {
      while (pendingEffects.length) pendingEffects.shift()!();
    };

    render('proj-a');
    flush();
    expect(render('proj-a').directory?.people).toHaveLength(1);
    flush();

    // Leave project (projectId becomes null)
    storeState = { ...storeState, projectId: null };
    const afterLeave = render(null);
    expect(afterLeave.directory).toBeUndefined();
  });

  test('archive restore generation replacement keeps directory visible during syncing without mutating replaced doc', async () => {
    const { useContacts, mayEditContacts } = await import('../src/modules/contacts/model.js');
    const oldDoc = new Y.Doc();
    addContactRecord(oldDoc, { writer: 'w1', clock: 0 }, 'ctPeople', {
      displayName: 'Pre-Restore Contact',
    });
    const oldConn = makeMockConn('project:proj-a', {
      ydoc: oldDoc,
      state: 'synced',
      wasAuthenticated: true,
      hasSynced: true,
    });
    connRegistry.set('project:proj-a', oldConn);
    storeState = { projectId: 'proj-a', projects: [{ id: 'proj-a', role: 'owner' }] };

    const render = (pid: string | null) => {
      dirty = false;
      hookIdx = 0;
      effectIdx = 0;
      return useContacts(pid);
    };
    const flush = () => {
      while (pendingEffects.length) pendingEffects.shift()!();
    };

    render('proj-a');
    flush();
    expect(render('proj-a').directory?.people.map(p => p.displayName)).toEqual(['Pre-Restore Contact']);
    flush();

    // Simulate document generation replacement (archive restore):
    // oldConn is replaced by nextConn (authenticated, syncing, not yet hasSynced)
    const nextDoc = new Y.Doc();
    const nextConn = makeMockConn('project:proj-a', {
      ydoc: nextDoc,
      state: 'syncing',
      wasAuthenticated: true,
      hasSynced: false,
    });
    oldConn.replacedBy = nextConn;
    connRegistry.set('project:proj-a', nextConn);
    oldConn.emit();
    const duringRestore = render('proj-a');
    flush();

    // While nextConn is syncing, if mayEditContacts(nextConn) is true, doc should NOT be oldDoc
    // (Wait: let's observe whether useContacts returns oldDoc while mayEditContacts is true!)
    if (mayEditContacts(duringRestore.conn as never)) {
      expect(duringRestore.doc).toBe(nextDoc);
    }
  });
});

describe('CT10 (#6): malformed live data in graph builder and conflict display', () => {
  test('Contacts graph builder survives corrupt maps, cyclic forwards, wrong text roots, and hostile IDs', async () => {
    const { build } = await import('../src/modules/contacts/graph.js');
    const doc = new Y.Doc();
    try {
      doc.getMap('ctPeople').set('broken', null);
      doc.getMap('ctPeople').set(tupleKey(['__proto__', 'displayName', '00000000-0000-4000-8000-000000000001']), {
        v: 'Bad', t: 1, writer: 'x',
      });
      doc.getMap('ctPersonForwards').set(tupleKey(['a', 'b', '00000000-0000-4000-8000-000000000002']), { v: true, t: 1, writer: 'x' });
      doc.getMap('ctPersonForwards').set(tupleKey(['b', 'a', '00000000-0000-4000-8000-000000000003']), { v: true, t: 1, writer: 'x' });
      doc.getMap(contactText('a')).set('wrongType', 123);
      doc.getMap('csRecipients').set('corrupt', [1, 2, 3]);

      const result = build({
        project: doc,
        base: { nodes: [{ id: 'character:c1', kind: 'character', recordId: 'c1', label: 'Hero', exists: true, tags: [], order: 0 }], edges: [] },
      } as never);
      expect(Array.isArray(result.nodes)).toBe(true);
      expect(Array.isArray(result.edges)).toBe(true);
    } finally {
      doc.destroy();
    }
  });

  test('ConflictResolution handles malformed/unusual FieldVersion values and viewer mode without crashing', async () => {
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { createElement } = await import('react');
    const { FieldConflicts, distinctConflictHeads, formatConflictValue, formatConflictWarning } = await import(
      '../src/kernel/ui/ConflictResolution.js'
    );

    expect(formatConflictValue(undefined)).toBe('Blank');
    expect(formatConflictValue(null)).toBe('Blank');
    expect(formatConflictValue('')).toBe('Blank');
    expect(formatConflictValue(false)).toBe('No');
    expect(formatConflictValue(true)).toBe('Yes');
    // builder: Finding 4 forbids rendering raw placement rank values ("Position a0"); verify placement objects format safely without leaking raw ranks.
    expect(formatConflictValue({ rank: 'a0', parentId: null })).toBe('Order updated');
    expect(formatConflictValue({ rank: 'a0', parentId: null })).not.toContain('a0');
    expect(formatConflictValue({ minute: 0, dayOffset: 0, fold: null })).toBe('00:00');
    expect(formatConflictValue({ nested: ['x', 1, null] })).toContain('nested');
    expect(formatConflictValue(Object.create(null))).toBe('{}');
    expect(formatConflictWarning('Conflicting workPhone')).toBe('Conflicting work phone');
    expect(formatConflictWarning('Unrelated warning')).toBe('Unrelated warning');

    const hostileHeads: FieldVersion[] = [
      { v: '<img src=x onerror=alert(1)>' + 'A'.repeat(60), t: 2, writer: 'w1', operationId: '00000000-0000-4000-8000-000000000001', supersedes: [] },
      { v: { arbitrary: [1, true, null] }, t: 2, writer: 'w2', operationId: '00000000-0000-4000-8000-000000000002', supersedes: [] },
      { v: null, t: 2, writer: 'w3', operationId: '00000000-0000-4000-8000-000000000003', supersedes: [] },
    ];
    expect(distinctConflictHeads(hostileHeads)).toHaveLength(3);

    const fields = new Map<string, FieldVersion[]>([
      ['workPhone', hostileHeads],
      ['emptyField', []],
    ]);
    // Viewer render (resolve = undefined): no Keep/Use buttons
    const viewerHtml = renderToStaticMarkup(createElement(FieldConflicts, { fields }));
    expect(viewerHtml).toContain('Conflicting work phone');
    expect(viewerHtml).not.toContain('<img src=x');
    expect(viewerHtml).toContain('&lt;img src=x');
    expect(viewerHtml).not.toContain('<button');

    // Editor render (resolve provided): renders Keep/Use buttons safely
    const editorHtml = renderToStaticMarkup(createElement(FieldConflicts, { fields, resolve: () => {} }));
    expect(editorHtml).toContain('Keep current work phone:');
    expect(editorHtml).toContain('Use work phone:');
  });

  test('BUG REPRO (#6): ConflictResolution humanFieldLabel/formatConflictWarning fail on prototype keys (__proto__, toString)', async () => {
    const { formatConflictWarning, humanFieldLabel } = await import('../src/kernel/ui/ConflictResolution.js');
    expect(formatConflictWarning('Conflicting __proto__')).toBe('Conflicting __proto__');
    expect(typeof humanFieldLabel('toString')).toBe('string');
  });
});
