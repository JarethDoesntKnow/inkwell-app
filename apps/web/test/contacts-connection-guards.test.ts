import { afterEach, describe, expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { addContactRecord, projectContacts } from '@inkwell/shared/modules/contacts';
import { createCallSheet } from '@inkwell/shared/modules/call-sheets';
import { createSchedule, createShootDay, projectSchedule } from '@inkwell/shared/modules/shooting-schedule';

type Listener = () => void;
interface FakeConn {
  name: string;
  ydoc: Y.Doc;
  state: 'connecting' | 'syncing' | 'synced' | 'offline' | 'readonly' | 'denied' | 'error';
  readOnly: boolean;
  localLoaded: boolean;
  wasAuthenticated: boolean;
  hasSynced: boolean;
  cachedSync?: boolean;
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
const acquireCounts = new Map<string, number>();
const releaseCounts = new Map<string, number>();
const storeState = {
  projectId: 'p1' as string | null,
  projects: [
    { id: 'p1', role: 'owner' },
    { id: 'p2', role: 'owner' },
  ],
};

vi.mock('../src/kernel/sync/connections.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/kernel/sync/connections.js')>();
  return {
    acquire: (name: string) => {
      acquireCounts.set(name, (acquireCounts.get(name) ?? 0) + 1);
      const c = registry.get(name);
      if (!c) throw new Error('Missing fake conn: ' + name);
      return c;
    },
    peek: (name: string) => registry.get(name),
    release: (name: string) => {
      releaseCounts.set(name, (releaseCounts.get(name) ?? 0) + 1);
    },
    latestConnection: actual.latestConnection,
    sourceReady: actual.sourceReady,
  };
});

vi.mock('../src/lib/store.js', () => ({
  useStore: Object.assign(
    (selector?: (s: typeof storeState) => unknown) => (selector ? selector(storeState) : storeState),
    { getState: () => storeState },
  ),
}));

vi.mock('../src/kernel/document/useModel.js', () => ({
  useModel: <T,>(conn: T) => conn,
}));

// Faithful React hook harness mirroring render -> commit -> useEffect ordering through real useDoc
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

function resetHarness() {
  for (const e of effectSlots) e?.cleanup?.();
  hookSlots = [];
  effectSlots = [];
  pendingEffects = [];
  dirty = false;
}

function renderOnce<T>(fn: () => T): T {
  dirty = false;
  hookIdx = 0;
  effectIdx = 0;
  return fn();
}

function flushEffects(strictMode = false) {
  while (pendingEffects.length) {
    const run = pendingEffects.shift()!;
    run();
    if (strictMode) {
      // Simulate React StrictMode double-invoking newly mounted/updated effects
      for (const slot of effectSlots) {
        if (slot && slot.cleanup) {
          slot.cleanup();
          const c = slot.fn();
          slot.cleanup = typeof c === 'function' ? c : undefined;
        }
      }
    }
  }
}

function renderAndFlush<T>(fn: () => T): T {
  let res = renderOnce(fn);
  for (let i = 0; i < 10; i++) {
    flushEffects();
    if (!dirty) break;
    res = renderOnce(fn);
  }
  return res;
}

const { mayEditContacts, useContacts } = await import('../src/modules/contacts/model.js');
const { contactGesture, target: historyTarget } = await import('../src/modules/contacts/history.js');
const { useCallSheets } = await import('../src/modules/call-sheets/model.js');
const { useShots } = await import('../src/modules/shot-list/data.js');
const { useStoryboard } = await import('../src/modules/storyboard/data.js');
const { useDoc } = await import('../src/kernel/sync/useDoc.js');
const { default: Recipient } = await import('../src/modules/contacts/Recipient.js');
const { AssignmentForm, assignmentReviewBasis, DepartmentForm, departmentReviewBasis, PersonForm } = await import('../src/modules/contacts/Forms.js');
const { contactsEditBlockReason } = await import('../src/modules/contacts/View.js');

afterEach(() => {
  resetHarness();
  for (const c of registry.values()) {
    try { c.ydoc.destroy(); } catch { /* already destroyed */ }
  }
  registry.clear();
  acquireCounts.clear();
  releaseCounts.clear();
  storeState.projectId = 'p1';
});

function collectElements(node: unknown, out: { type: unknown; props: Record<string, unknown> }[] = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const child of node) collectElements(child, out);
    return out;
  }
  const el = node as { type?: unknown; props?: Record<string, unknown> };
  if ('type' in el && el.props) {
    out.push({ type: el.type, props: el.props });
    if (el.props.children) collectElements(el.props.children, out);
  }
  return out;
}

describe('Items 1-2: retained projection is display-only and connections are validated on every render', () => {
  test('real useDoc never leaks Project 1 data on first render of Project 2 or null across Contacts, Call Sheets, Shot List, and Storyboard', () => {
    const doc1 = new Y.Doc();
    addContactRecord(doc1, { writer: 'seed', clock: 0 }, 'ctPeople', { displayName: 'P1 Secret' });
    const schedId = createSchedule(doc1, { writer: 'seed', clock: 1 }, 'Main', []);
    const dayId = createShootDay(doc1, { writer: 'seed', clock: 2 }, schedId, 'Day 1', 'UTC');
    const day = projectSchedule(doc1).days.find(d => d.id === dayId)!;
    createCallSheet(doc1, { writer: 'seed', clock: 3 }, day, undefined, 'cs1');

    const doc2 = new Y.Doc();
    registry.set('project:p1', makeConn('project:p1', {
      ydoc: doc1, state: 'synced', wasAuthenticated: true, hasSynced: true, localLoaded: true,
    }));
    registry.set('project:p2', makeConn('project:p2', {
      ydoc: doc2, state: 'connecting', wasAuthenticated: false, hasSynced: false, localLoaded: false,
    }));
    registry.set('doc:script1', makeConn('doc:script1', {
      state: 'synced', wasAuthenticated: true, hasSynced: true, localLoaded: true,
    }));

    // 1. Contacts
    const c1 = renderAndFlush(() => useContacts('p1'));
    expect(c1.directory?.people.map(p => p.displayName)).toEqual(['P1 Secret']);
    storeState.projectId = 'p2';
    const c2First = renderOnce(() => useContacts('p2'));
    expect(c2First.conn).toBeNull();
    expect(c2First.doc).toBeUndefined();
    expect(c2First.directory).toBeUndefined();
    const c2Settled = renderAndFlush(() => useContacts('p2'));
    expect(c2Settled.conn?.name).toBe('project:p2');
    expect(c2Settled.directory).toBeUndefined();
    expect(c2Settled.doc).toBe(doc2);
    const cNullFirst = renderOnce(() => useContacts(null));
    expect(cNullFirst.conn).toBeNull();
    expect(cNullFirst.directory).toBeUndefined();
    resetHarness();

    // 2. Call Sheets
    storeState.projectId = 'p1';
    const cs1 = renderAndFlush(() => useCallSheets('p1'));
    expect(cs1.projection?.sheets.length).toBe(1);
    storeState.projectId = 'p2';
    const cs2First = renderOnce(() => useCallSheets('p2'));
    expect(cs2First.conn).toBeNull();
    expect(cs2First.projection).toBeUndefined();
    resetHarness();

    // 3. Shot List
    storeState.projectId = 'p1';
    const sh1 = renderAndFlush(() => useShots('p1', 'script1'));
    expect(sh1.project?.name).toBe('project:p1');
    storeState.projectId = 'p2';
    const sh2First = renderOnce(() => useShots('p2', 'script1'));
    expect(sh2First.project).toBeNull();
    expect(sh2First.projection).toBeNull();
    resetHarness();

    // 4. Storyboard
    storeState.projectId = 'p1';
    const sb1 = renderAndFlush(() => useStoryboard('p1', 'script1'));
    expect(sb1.project?.name).toBe('project:p1');
    storeState.projectId = 'p2';
    const sb2First = renderOnce(() => useStoryboard('p2', 'script1'));
    expect(sb2First.project).toBeNull();
    expect(sb2First.projection).toBeNull();
  });

  test('mayEditContacts and Contacts history target are inert when unsynced, wrong project, replaced, denied, error, or null, and allow cached offline', () => {
    const doc1 = new Y.Doc();
    addContactRecord(doc1, { writer: 'w1', clock: 0 }, 'ctPeople', { displayName: 'Alice' });
    contactGesture(doc1, 'directory', origin => {
      addContactRecord(doc1, { writer: 'w1', clock: 1 }, 'ctPeople', { displayName: 'Bob' }, origin);
    });

    const synced = makeConn('project:p1', {
      ydoc: doc1, state: 'synced', wasAuthenticated: true, hasSynced: true, localLoaded: true,
    });
    const unsynced = makeConn('project:p1', {
      ydoc: doc1, state: 'syncing', wasAuthenticated: true, hasSynced: false, localLoaded: false,
    });
    const otherProject = makeConn('project:p2', {
      ydoc: doc1, state: 'synced', wasAuthenticated: true, hasSynced: true, localLoaded: true,
    });
    const replaced = makeConn('project:p1', {
      ydoc: doc1, state: 'synced', wasAuthenticated: true, hasSynced: true, localLoaded: true, replacedBy: unsynced,
    });
    const denied = makeConn('project:p1', {
      ydoc: doc1, state: 'denied', wasAuthenticated: true, hasSynced: true, localLoaded: true,
    });
    const errored = makeConn('project:p1', {
      ydoc: doc1, state: 'error', wasAuthenticated: true, hasSynced: true, localLoaded: true,
    });
    const offlineCached = makeConn('project:p1', {
      ydoc: doc1, state: 'offline', wasAuthenticated: true, hasSynced: false, cachedSync: true, localLoaded: true,
    });
    const offlineCachedConnecting = makeConn('project:p1', {
      ydoc: doc1, state: 'connecting', wasAuthenticated: false, hasSynced: false, cachedSync: true, localLoaded: true,
    });
    const offlineUncachedAuthed = makeConn('project:p1', {
      ydoc: doc1, state: 'offline', wasAuthenticated: true, hasSynced: false, cachedSync: false, localLoaded: true,
    });

    expect(mayEditContacts(synced as never)).toBe(true);
    expect(mayEditContacts(offlineCached as never)).toBe(true);
    expect(mayEditContacts(offlineCachedConnecting as never)).toBe(true);
    expect(mayEditContacts(offlineUncachedAuthed as never)).toBe(false);
    expect(mayEditContacts(unsynced as never)).toBe(false);
    expect(mayEditContacts(otherProject as never)).toBe(false);
    expect(mayEditContacts(replaced as never)).toBe(false);
    expect(mayEditContacts(denied as never)).toBe(false);
    expect(mayEditContacts(errored as never)).toBe(false);
    expect(mayEditContacts(null)).toBe(false);

    // History target becomes inert once connection transitions to replaced or unsynced
    registry.set('project:p1', synced);
    const t = historyTarget({ projectId: 'p1', canEdit: true, payload: {} } as never);
    expect(t).not.toBeNull();
    expect(t!.canUndo()).toBe(true);
    synced.replacedBy = unsynced;
    expect(t!.canUndo()).toBe(false);
    t!.undo();
    // Bob is still present because undo was inert on replaced connection
    expect(projectContacts(doc1).people.map(p => p.displayName).sort()).toEqual(['Alice', 'Bob']);

    registry.set('project:p1', unsynced);
    expect(historyTarget({ projectId: 'p1', canEdit: true, payload: {} } as never)).toBeNull();
  });

  test('Recipient create and compare write paths are inert while replacement connection is unsynced (retained display-only directory)', () => {
    const doc1 = new Y.Doc();
    const personId = addContactRecord(doc1, { writer: 'seed', clock: 0 }, 'ctPeople', {
      displayName: 'Original Actor',
      workPhone: '+1-555-0100',
    });
    const conn1 = makeConn('project:p1', {
      ydoc: doc1, state: 'synced', wasAuthenticated: true, hasSynced: true, localLoaded: true,
    });
    registry.set('project:p1', conn1);

    const accept = vi.fn();
    const action = {
      kind: 'recipient',
      editable: true,
      label: (text: string) => text,
      version: () => 'v1',
      accept,
      row: { id: 'r1', displayName: 'Draft', phone: '', email: '', contactId: personId },
    };

    // Initial synced render: open create dialog while synced
    let tree = renderAndFlush(() => Recipient({ docId: 'sheet1', context: action }));
    let elements = collectElements(tree);
    const createBtn = elements.find(e => e.type === 'button' && e.props.children === 'Create linked contact');
    expect(createBtn).toBeDefined();
    expect(createBtn!.props['aria-disabled']).toBe(false);
    (createBtn!.props.onClick as () => void)();
    tree = renderAndFlush(() => Recipient({ docId: 'sheet1', context: action }));
    elements = collectElements(tree);
    expect(elements.some(e => e.type === PersonForm)).toBe(true);

    // Now replace conn1 -> conn2 (authenticated, syncing, doc1 destroyed)
    const doc2 = new Y.Doc();
    const conn2 = makeConn('project:p1', {
      ydoc: doc2, state: 'syncing', wasAuthenticated: true, hasSynced: false, localLoaded: false,
    });
    registry.set('project:p1', conn2);
    conn1.replacedBy = conn2;
    conn1.emit();
    doc1.destroy();

    tree = renderAndFlush(() => Recipient({ docId: 'sheet1', context: action }));
    elements = collectElements(tree);
    const form = elements.find(e => e.type === PersonForm);
    expect(form).toBeDefined();
    // Attempting to save through the still-open PersonForm while conn2 is unsynced must be inert!
    const saved = (form!.props.save as (fields: Record<string, string>) => boolean)({ displayName: 'Lost Contact' });
    expect(saved).toBe(false);
    expect(accept).not.toHaveBeenCalled();
    expect(projectContacts(doc2).people).toHaveLength(0);

    // Also verify compare/link button is aria-disabled and inert during unsynced replacement
    const compareBtn = elements.find(e => e.type === 'button' && e.props.children === 'Compare contact details');
    expect(compareBtn).toBeDefined();
    expect(compareBtn!.props['aria-disabled']).toBe(true);
    (compareBtn!.props.onClick as () => void)();
    tree = renderAndFlush(() => Recipient({ docId: 'sheet1', context: action }));
    // Still in 'create' mode (compare button click was ignored)
    expect(collectElements(tree).some(e => e.type === PersonForm)).toBe(true);
    expect(accept).not.toHaveBeenCalled();
  });

  test('real useDoc transitions A -> B, A -> null, A -> B -> A never return wrong connection and keep acquire/release balanced (including StrictMode double effects)', () => {
    const connA = makeConn('project:A', { state: 'synced', hasSynced: true, wasAuthenticated: true, localLoaded: true });
    const connB = makeConn('project:B', { state: 'synced', hasSynced: true, wasAuthenticated: true, localLoaded: true });
    const unnamed = makeConn('', { state: 'synced', hasSynced: true, wasAuthenticated: true, localLoaded: true });
    registry.set('project:A', connA);
    registry.set('project:B', connB);
    registry.set('project:unnamed', unnamed);

    const netRefs = (name: string) => (acquireCounts.get(name) ?? 0) - (releaseCounts.get(name) ?? 0);

    for (const strictMode of [false, true]) {
      resetHarness();
      acquireCounts.clear();
      releaseCounts.clear();

      // Mount on A
      const r0 = renderOnce(() => useDoc('project:A'));
      expect(r0).toBeNull();
      flushEffects(strictMode);
      const rA = renderOnce(() => useDoc('project:A'));
      expect(rA).toBe(connA);
      flushEffects(strictMode);
      expect(netRefs('project:A')).toBe(1);

      // A -> B: first render must NOT return A
      const rABFirst = renderOnce(() => useDoc('project:B'));
      expect(rABFirst).toBeNull();
      flushEffects(strictMode);
      const rB = renderOnce(() => useDoc('project:B'));
      expect(rB).toBe(connB);
      flushEffects(strictMode);
      expect(netRefs('project:A')).toBe(0);
      expect(netRefs('project:B')).toBe(1);

      // B -> A: first render must NOT return B
      const rBAFirst = renderOnce(() => useDoc('project:A'));
      expect(rBAFirst).toBeNull();
      flushEffects(strictMode);
      const rA2 = renderOnce(() => useDoc('project:A'));
      expect(rA2).toBe(connA);
      flushEffects(strictMode);
      expect(netRefs('project:B')).toBe(0);
      expect(netRefs('project:A')).toBe(1);

      // A -> null: first render must NOT return A
      const rNullFirst = renderOnce(() => useDoc(null));
      expect(rNullFirst).toBeNull();
      flushEffects(strictMode);
      expect(netRefs('project:A')).toBe(0);
      expect(netRefs('project:B')).toBe(0);

      // Unmount leaves all counts balanced
      resetHarness();
      expect(netRefs('project:A')).toBe(0);
      expect(netRefs('project:B')).toBe(0);
    }

    // Falsy connection name must never be returned by useDoc
    const rUnnamed = renderAndFlush(() => useDoc('project:unnamed'));
    expect(rUnnamed).toBeNull();
  });

  test('offline reload from local cache allows viewing and editing Contacts, while uncached offline stays blocked', () => {
    const doc1 = new Y.Doc();
    addContactRecord(doc1, { writer: 'seed', clock: 0 }, 'ctPeople', { displayName: 'Cached Person' });
    const reloadedOffline = makeConn('project:p1', {
      ydoc: doc1, state: 'offline', wasAuthenticated: false, hasSynced: false, localLoaded: true, cachedSync: true,
    });
    registry.set('project:p1', reloadedOffline);

    const view = renderAndFlush(() => useContacts('p1'));
    expect(view.directory?.people.map(p => p.displayName)).toEqual(['Cached Person']);
    expect(view.doc).toBe(doc1);
    expect(mayEditContacts(reloadedOffline as never)).toBe(true);
    expect(contactsEditBlockReason(true, reloadedOffline as never, doc1)).toBeUndefined();

    // Viewer reloading offline can read cached contacts, but cannot edit
    storeState.projects[0].role = 'viewer';
    expect(mayEditContacts(reloadedOffline as never)).toBe(false);
    expect(contactsEditBlockReason(true, reloadedOffline as never, doc1)).toBe('Editing requires project editor access.');
    storeState.projects[0].role = 'owner';

    // Uncached offline (never synced on this browser) must NOT be readable or editable
    resetHarness();
    const uncachedOffline = makeConn('project:p1', {
      ydoc: doc1, state: 'offline', wasAuthenticated: false, hasSynced: false, localLoaded: true, cachedSync: false,
    });
    registry.set('project:p1', uncachedOffline);
    const uncachedView = renderAndFlush(() => useContacts('p1'));
    expect(uncachedView.directory).toBeUndefined();
    expect(mayEditContacts(uncachedOffline as never)).toBe(false);
    expect(contactsEditBlockReason(true, uncachedOffline as never, doc1)).toBe('Contacts are unavailable offline until synced.');
  });

  test('contactsEditBlockReason reports accurate wording for syncing, error, offline, and editor access states', () => {
    const doc1 = new Y.Doc();
    const syncing = makeConn('project:p1', { ydoc: doc1, state: 'syncing', wasAuthenticated: true, hasSynced: false, localLoaded: false });
    const errored = makeConn('project:p1', { ydoc: doc1, state: 'error', wasAuthenticated: true, hasSynced: false, localLoaded: false });
    const denied = makeConn('project:p1', { ydoc: doc1, state: 'denied', wasAuthenticated: false, hasSynced: false, localLoaded: false });
    const readOnly = makeConn('project:p1', { ydoc: doc1, state: 'readonly', readOnly: true, wasAuthenticated: true, hasSynced: true, localLoaded: true });

    expect(contactsEditBlockReason(true, syncing as never, doc1)).toContain('still syncing');
    expect(contactsEditBlockReason(true, errored as never, doc1)).toContain('could not connect');
    expect(contactsEditBlockReason(true, denied as never, doc1)).toBe('Editing requires project editor access.');
    expect(contactsEditBlockReason(true, readOnly as never, doc1)).toBe('Editing requires project editor access.');
    expect(contactsEditBlockReason(false, syncing as never, doc1)).toBe('Editing requires project editor access.');
  });

  test('dialogs left open across a document replacement require re-review when data differs and never write nonexistent IDs', () => {
    // 1. AssignmentForm across replacement: changed record requires re-review; removed record blocks save
    const doc1 = new Y.Doc();
    const p1 = addContactRecord(doc1, { writer: 'w', clock: 0 }, 'ctPeople', { displayName: 'Alex' });
    const d1 = addContactRecord(doc1, { writer: 'w', clock: 1 }, 'ctDepartments', { name: 'Camera' });
    const crew1 = addContactRecord(doc1, { writer: 'w', clock: 2 }, 'ctCrew', {
      personId: p1, departmentId: d1, job: 'DP', startDate: null, endDate: null,
    });
    const dir1 = projectContacts(doc1);
    const existing1 = dir1.crew.find(row => row.id === crew1)!;
    const basis1 = assignmentReviewBasis(dir1, 'crew', existing1, p1, d1);

    const doc2 = new Y.Doc();
    addContactRecord(doc2, { writer: 'w2', clock: 0 }, 'ctPeople', { displayName: 'Alex' }, undefined, p1);
    addContactRecord(doc2, { writer: 'w2', clock: 1 }, 'ctDepartments', { name: 'Camera' }, undefined, d1);
    addContactRecord(doc2, { writer: 'w2', clock: 2 }, 'ctCrew', {
      personId: p1, departmentId: d1, job: 'Gaffer', startDate: null, endDate: null,
    }, undefined, crew1);
    const dir2 = projectContacts(doc2);

    const saveSpy = vi.fn(() => true);
    let reviewed = false;
    let tree = renderAndFlush(() => AssignmentForm({
      directory: dir2, kind: 'crew', personId: p1, existing: existing1,
      docReplaced: true, openedBasis: basis1, onReview: () => { reviewed = true; },
      close: () => {}, save: saveSpy,
    }));
    let elements = collectElements(tree);
    const saveBtn = elements.find(e => e.type === 'button' && e.props.children === 'Save assignment');
    expect(saveBtn?.props['aria-disabled']).toBe(true);
    const reviewBtn = elements.find(e => e.type === 'button' && e.props.children === 'Review updated assignment');
    expect(reviewBtn).toBeDefined();
    (reviewBtn!.props.onClick as () => void)();
    expect(reviewed).toBe(true);

    // Removed assignment in replacement doc3: blocked and never writes nonexistent ID
    resetHarness();
    const doc3 = new Y.Doc();
    addContactRecord(doc3, { writer: 'w3', clock: 0 }, 'ctPeople', { displayName: 'Alex' }, undefined, p1);
    const dir3 = projectContacts(doc3);
    tree = renderAndFlush(() => AssignmentForm({
      directory: dir3, kind: 'crew', personId: p1, existing: existing1,
      docReplaced: true, openedBasis: basis1, close: () => {}, save: saveSpy,
    }));
    elements = collectElements(tree);
    expect(elements.find(e => e.type === 'button' && e.props.children === 'Save assignment')?.props['aria-disabled']).toBe(true);
    expect(elements.some(e => e.type === 'p' && e.props.role === 'alert' && String(e.props.children).includes('no longer available'))).toBe(true);
    expect(saveSpy).not.toHaveBeenCalled();

    // 2. DepartmentForm across replacement with changed department list requires re-review
    resetHarness();
    const deptSave = vi.fn(() => true);
    let deptReviewed = false;
    const deptBasis1 = departmentReviewBasis(dir1);
    const deptBasis3 = departmentReviewBasis(dir3);
    expect(deptBasis1).not.toBe(deptBasis3);
    tree = renderAndFlush(() => DepartmentForm({
      stale: true, onReview: () => { deptReviewed = true; }, close: () => {}, save: deptSave,
    }));
    elements = collectElements(tree);
    expect(elements.find(e => e.type === 'button' && e.props.children === 'Create department')?.props['aria-disabled']).toBe(true);
    const deptReviewBtn = elements.find(e => e.type === 'button' && e.props.children === 'Review and continue');
    expect(deptReviewBtn).toBeDefined();
    (deptReviewBtn!.props.onClick as () => void)();
    expect(deptReviewed).toBe(true);
    expect(deptSave).not.toHaveBeenCalled();

    // 3. Recipient compare across replacement: changed person requires re-review; removed person blocks accept
    resetHarness();
    const rDoc1 = new Y.Doc();
    const rp1 = addContactRecord(rDoc1, { writer: 'r1', clock: 0 }, 'ctPeople', { displayName: 'Morgan', workPhone: '+1-111' });
    const rConn1 = makeConn('project:p1', { ydoc: rDoc1, state: 'synced', wasAuthenticated: true, hasSynced: true, localLoaded: true });
    registry.set('project:p1', rConn1);

    const accept = vi.fn();
    const action = {
      kind: 'recipient',
      editable: true,
      label: (text: string) => text,
      version: () => 'v1',
      accept,
      row: { id: 'row1', displayName: 'Morgan', phone: '+1-000', email: '', contactId: undefined as string | undefined },
    };

    // Open compare dialog and choose rp1 on rDoc1
    tree = renderAndFlush(() => Recipient({ docId: 'sheet1', context: action }));
    let linkBtn = collectElements(tree).find(e => e.type === 'button' && e.props.children === 'Link contact');
    (linkBtn!.props.onClick as () => void)();
    tree = renderAndFlush(() => Recipient({ docId: 'sheet1', context: action }));
    const selectEl = collectElements(tree).find(e => e.type === 'select');
    (selectEl!.props.onChange as (ev: { currentTarget: { value: string } }) => void)({ currentTarget: { value: rp1 } });
    tree = renderAndFlush(() => Recipient({ docId: 'sheet1', context: action }));
    expect(collectElements(tree).find(e => e.type === 'button' && e.props.children === 'Accept selected contact details')?.props['aria-disabled']).toBe(false);

    // Replace rDoc1 -> rDoc2 where rp1 has a DIFFERENT phone
    const rDoc2 = new Y.Doc();
    addContactRecord(rDoc2, { writer: 'r2', clock: 0 }, 'ctPeople', { displayName: 'Morgan', workPhone: '+1-999' }, undefined, rp1);
    const rConn2 = makeConn('project:p1', { ydoc: rDoc2, state: 'synced', wasAuthenticated: true, hasSynced: true, localLoaded: true });
    registry.set('project:p1', rConn2);
    rConn1.replacedBy = rConn2;
    rConn1.emit();
    tree = renderAndFlush(() => Recipient({ docId: 'sheet1', context: action }));
    elements = collectElements(tree);
    const acceptBeforeReview = elements.find(e => e.type === 'button' && e.props.children === 'Accept selected contact details');
    expect(acceptBeforeReview?.props['aria-disabled']).toBe(true);
    (acceptBeforeReview!.props.onClick as () => void)();
    expect(accept).not.toHaveBeenCalled();

    // Clicking "Review updated contact" clears stale state and re-enables accept
    const reviewContactBtn = elements.find(e => e.type === 'button' && e.props.children === 'Review updated contact');
    expect(reviewContactBtn).toBeDefined();
    (reviewContactBtn!.props.onClick as () => void)();
    tree = renderAndFlush(() => Recipient({ docId: 'sheet1', context: action }));
    expect(collectElements(tree).find(e => e.type === 'button' && e.props.children === 'Accept selected contact details')?.props['aria-disabled']).toBe(false);

    // Replace rDoc2 -> rDoc3 where rp1 no longer exists: accept is blocked and never writes nonexistent ID
    const rDoc3 = new Y.Doc();
    const rConn3 = makeConn('project:p1', { ydoc: rDoc3, state: 'synced', wasAuthenticated: true, hasSynced: true, localLoaded: true });
    registry.set('project:p1', rConn3);
    rConn2.replacedBy = rConn3;
    rConn2.emit();
    tree = renderAndFlush(() => Recipient({ docId: 'sheet1', context: action }));
    elements = collectElements(tree);
    const acceptWhenGone = elements.find(e => e.type === 'button' && e.props.children === 'Accept selected contact details');
    expect(acceptWhenGone?.props['aria-disabled']).toBe(true);
    (acceptWhenGone!.props.onClick as () => void)();
    expect(accept).not.toHaveBeenCalled();

    doc1.destroy(); doc2.destroy(); doc3.destroy(); rDoc1.destroy(); rDoc2.destroy(); rDoc3.destroy();
  });
});
