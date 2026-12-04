import { afterEach, expect, test, vi } from 'vitest';

// qa-s3a BUG REPRO (Major, Stability / S24):
// In apps/web/src/kernel/sync/useDoc.ts, effect 1 calls acquire(name) -> setConn(c),
// and effect 2 (on the next render) subscribes via conn.on(...) to follow conn.replacedBy.
// If replaceGeneration() completes between acquire(name) and effect 2 subscribing,
// conn.replacedBy is already set and conn will never emit() again. Because effect 2
// does not check `if (conn.replacedBy) { setConn(latestConnection(conn)); return; }`,
// any view using useDoc (e.g. ShotView) stays permanently wedged on the dead DocConnection
// showing "Loading shot list and script…" forever even though the new connection is synced.

type Listener = () => void;
// builder: useDoc now strictly matches conn.name against the requested document name; provide the matching name on the test fake.
interface FakeConn {
  id: string;
  name: string;
  replacedBy: FakeConn | null;
  listeners: Set<Listener>;
  on(l: Listener): () => void;
  emit(): void;
}

function makeConn(id: string): FakeConn {
  const listeners = new Set<Listener>();
  return {
    id,
    name: 'project:p1',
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

let currentConn: FakeConn;

vi.mock('../src/kernel/sync/connections.js', () => ({
  acquire: () => currentConn,
  release: () => {},
  latestConnection: (c: FakeConn) => {
    let cur = c;
    while (cur.replacedBy) cur = cur.replacedBy;
    return cur;
  },
}));

// Minimal React hook harness to drive exact effect commit timing between render 1 and render 2.
let states: unknown[] = [];
let stateIdx = 0;
let effects: { deps: unknown[] | undefined; fn: () => void | (() => void); cleanup?: () => void }[] = [];
let effectIdx = 0;
let dirty = false;

vi.mock('react', () => ({
  useState: <T,>(init: T): [T, (v: T) => void] => {
    const i = stateIdx++;
    if (!(i in states)) states[i] = init;
    return [states[i] as T, (v: T) => { if (states[i] !== v) { states[i] = v; dirty = true; } }];
  },
  useReducer: <T,>(reducer: (s: T, a?: unknown) => T, init: T): [T, () => void] => {
    const i = stateIdx++;
    if (!(i in states)) states[i] = init;
    return [states[i] as T, () => { states[i] = reducer(states[i] as T); dirty = true; }];
  },
  useEffect: (fn: () => void | (() => void), deps?: unknown[]) => {
    const i = effectIdx++;
    const prev = effects[i];
    const changed = !prev || !deps || !prev.deps || deps.some((d, j) => !Object.is(d, prev.deps![j]));
    if (changed) effects[i] = { deps, fn, cleanup: prev?.cleanup };
  },
}));

afterEach(() => {
  vi.useRealTimers();
  for (const e of effects) e.cleanup?.();
  states = [];
  effects = [];
});

test('BUG REPRO: useDoc stays stuck on a replaced DocConnection when replacement finishes before effect 2 subscribes', async () => {
  vi.useFakeTimers();
  const { useDoc } = await import('../src/kernel/sync/useDoc.js');

  const oldConn = makeConn('gen-0');
  const nextConn = makeConn('gen-1');
  currentConn = oldConn;

  const pendingEffects: (() => void)[] = [];
  function render() {
    dirty = false;
    stateIdx = 0;
    effectIdx = 0;
    const prevSnapshot = effects.map(e => e?.fn);
    const result = useDoc('project:p1') as unknown as FakeConn | null;
    for (let i = 0; i < effects.length; i++) {
      if (effects[i] && effects[i].fn !== prevSnapshot[i]) {
        const entry = effects[i];
        pendingEffects.push(() => {
          entry.cleanup?.();
          const c = entry.fn();
          entry.cleanup = typeof c === 'function' ? c : undefined;
        });
      }
    }
    return result;
  }

  function flushEffects() {
    while (pendingEffects.length) pendingEffects.shift()!();
  }

  // Render 1: effect 1 acquires oldConn and calls setConn(oldConn).
  expect(render()).toBeNull();
  flushEffects();
  expect(dirty).toBe(true);

  // Race window: replaceGeneration() completes BEFORE Render 2 commits effect 2!
  oldConn.replacedBy = nextConn;
  currentConn = nextConn;
  oldConn.emit(); // No listener from useDoc is attached yet!

  // Render 2 + Render 3 (after effect 2 force() and 300ms fallback timer):
  let returned = render();
  flushEffects();
  vi.advanceTimersByTime(500);
  while (dirty) {
    returned = render();
    flushEffects();
  }

  // useDoc MUST have followed oldConn.replacedBy to nextConn instead of staying wedged on oldConn!
  expect(returned?.id).toBe('gen-1');
});
