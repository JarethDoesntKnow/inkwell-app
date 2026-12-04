import { layoutFor } from '#modules/pagination';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { acquire, peek, release } from '../kernel/sync/connections.js';

vi.mock('./store.js', () => ({ useStore: { getState: () => ({ toast: vi.fn() }) } }));

vi.mock('@hocuspocus/provider', () => ({
  HocuspocusProviderWebsocket: class { status = 'disconnected'; },
  HocuspocusProvider: class {
    isSynced = false;
    attach() {}
    destroy() {}
  },
}));

vi.mock('y-indexeddb', () => ({
  IndexeddbPersistence: class {
    private loaded?: () => void;
    once(_event: string, callback: () => void) { this.loaded = callback; }
    get destroy() { return Promise.resolve(); }
    finishLoading() { this.loaded?.(); }
  },
}));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('location', { protocol: 'http:', host: 'localhost' });
});
afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('acquired connections share the document and survive a quick remount', () => {
  const name = 'doc:remount';
  const first = acquire(name);
  try {
    expect(acquire(name)).toBe(first);
    release(name);
    expect(first.refs).toBe(1);
    release(name);
    vi.advanceTimersByTime(1000);
    expect(acquire(name)).toBe(first);
    vi.advanceTimersByTime(30000);
    expect(peek(name)).toBe(first);
  } finally {
    release(name);
  }
  vi.advanceTimersByTime(30000);
  expect(peek(name)).toBeUndefined();
  const fresh = acquire(name);
  expect(fresh.ydoc).not.toBe(first.ydoc);
  release(name);
});

test('local data becomes available before server sync', () => {
  const conn = acquire('doc:local');
  try {
    const meta = conn.ydoc.getMap('meta');
    const observed: string[] = [];
    const off = conn.on(() => { if (conn.localLoaded) observed.push(conn.script.meta.lang || ''); });
    conn.ydoc.transact(() => meta.set('lang', 'de'), conn.idb);
    (conn.idb as unknown as { finishLoading(): void }).finishLoading();
    expect(conn.provider.isSynced).toBe(false);
    expect(observed).toEqual(['de']);
    off();
  } finally {
    release(conn.name);
  }
});

test('document updates invalidate the script and layout immediately and batch notifications', () => {
  const conn = acquire('doc:cache');
  try {
    const before = layoutFor(conn.script);
    const script = conn.script;
    expect(layoutFor(conn.script)).toBe(before);
    const updated = vi.fn();
    const off = conn.onModel(updated);
    conn.ydoc.getMap('meta').set('template', 'av');
    conn.ydoc.getMap('meta').set('lang', 'de');
    expect(conn.script).not.toBe(script);
    expect(layoutFor(conn.script)).not.toBe(before);
    expect(layoutFor(conn.script).format.id).toBe('av');
    expect(updated).not.toHaveBeenCalled();
    vi.advanceTimersByTime(250);
    expect(updated).toHaveBeenCalledTimes(1);
    off();
  } finally {
    release(conn.name);
  }
});
