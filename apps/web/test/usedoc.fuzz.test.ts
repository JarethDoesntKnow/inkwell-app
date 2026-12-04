import { afterEach, expect, test, vi } from 'vitest';
import fc from 'fast-check';

type Listener = () => void;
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
    name: 'project:fuzz',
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
let acquireCount = 0;
let releaseCount = 0;

vi.mock('../src/kernel/sync/connections.js', () => ({
  acquire: () => {
    acquireCount++;
    return currentConn;
  },
  release: () => {
    releaseCount++;
  },
  latestConnection: (c: FakeConn) => {
    let cur = c;
    while (cur.replacedBy) cur = cur.replacedBy;
    return cur;
  },
}));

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
  acquireCount = 0;
  releaseCount = 0;
});

type Step = 'render' | 'flushOneEffect' | 'flushAllEffects' | 'replace' | 'replaceChain' | 'emitOld' | 'emitCurrent' | 'tick300';

const runs = Number(process.env.FUZZ_RUNS) || 150;

test('property: arbitrary interleavings of renders, effects, replacements, chains and timers never wedge useDoc on a dead connection', async () => {
  vi.useFakeTimers();
  const { useDoc } = await import('../src/kernel/sync/useDoc.js');

  fc.assert(
    fc.property(
      fc.array(
        fc.constantFrom<Step>('render', 'flushOneEffect', 'flushAllEffects', 'replace', 'replaceChain', 'emitOld', 'emitCurrent', 'tick300'),
        { minLength: 3, maxLength: 25 },
      ),
      (steps) => {
        for (const e of effects) e.cleanup?.();
        states = [];
        effects = [];
        dirty = false;
        acquireCount = 0;
        releaseCount = 0;

        let gen = 0;
        const history: FakeConn[] = [];
        currentConn = makeConn('gen-0');
        history.push(currentConn);

        const pendingEffects: (() => void)[] = [];
        let lastReturned: FakeConn | null = null;

        const render = () => {
          dirty = false;
          stateIdx = 0;
          effectIdx = 0;
          const prevFns = effects.map(e => e?.fn);
          lastReturned = useDoc('project:fuzz') as unknown as FakeConn | null;
          for (let i = 0; i < effects.length; i++) {
            if (effects[i] && effects[i].fn !== prevFns[i]) {
              const entry = effects[i];
              pendingEffects.push(() => {
                entry.cleanup?.();
                const cleanup = entry.fn();
                entry.cleanup = typeof cleanup === 'function' ? cleanup : undefined;
              });
            }
          }
        };

        const replace = () => {
          const prev = currentConn;
          const next = makeConn(`gen-${++gen}`);
          prev.replacedBy = next;
          currentConn = next;
          history.push(next);
          prev.emit();
        };

        // Initial render starts lifecycle.
        render();

        for (const step of steps) {
          if (step === 'render') render();
          else if (step === 'flushOneEffect') pendingEffects.shift()?.();
          else if (step === 'flushAllEffects') { while (pendingEffects.length) pendingEffects.shift()!(); }
          else if (step === 'replace') replace();
          else if (step === 'replaceChain') { replace(); replace(); replace(); }
          else if (step === 'emitOld') history[0].emit();
          else if (step === 'emitCurrent') currentConn.emit();
          else if (step === 'tick300') vi.advanceTimersByTime(300);
        }

        // Quiesce React render + effect queue.
        let guard = 0;
        while ((pendingEffects.length > 0 || dirty) && guard++ < 50) {
          while (pendingEffects.length) pendingEffects.shift()!();
          if (dirty) render();
        }
        vi.advanceTimersByTime(300);
        while ((pendingEffects.length > 0 || dirty) && guard++ < 50) {
          while (pendingEffects.length) pendingEffects.shift()!();
          if (dirty) render();
        }

        // Must have converged to the live latest connection and be actively subscribed to it.
        expect(lastReturned?.id).toBe(currentConn.id);
        expect(currentConn.listeners.size).toBe(1);
        for (const dead of history.slice(0, -1)) {
          expect(dead.listeners.size).toBe(0);
        }

        // Clean unmount balances acquire/release and unsubscribes.
        for (const e of effects) e.cleanup?.();
        expect(currentConn.listeners.size).toBe(0);
        expect(releaseCount).toBe(acquireCount);
      },
    ),
    { numRuns: runs },
  );
});
