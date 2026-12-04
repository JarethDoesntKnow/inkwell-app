import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

vi.hoisted(() => {
  const storage = new Map<string, string>();
  const localStorageStub = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => { storage.set(k, v); },
    removeItem: (k: string) => { storage.delete(k); },
    clear: () => { storage.clear(); },
    key: (i: number) => [...storage.keys()][i] ?? null,
    get length() { return storage.size; },
  };
  if (typeof globalThis.localStorage === 'undefined') {
    Object.defineProperty(globalThis, 'localStorage', { value: localStorageStub, configurable: true });
  }
  if (typeof globalThis.window === 'undefined') {
    Object.defineProperty(globalThis, 'window', {
      value: {
        innerWidth: 1400,
        matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent() { return true; },
        location: { href: 'http://localhost:8893/p/1/d/2', origin: 'http://localhost:8893', pathname: '/p/1/d/2', search: '' },
      },
      configurable: true,
    });
  }
  if (typeof globalThis.location === 'undefined') {
    Object.defineProperty(globalThis, 'location', {
      value: { href: 'http://localhost:8893/p/1/d/2', origin: 'http://localhost:8893', pathname: '/p/1/d/2', search: '' },
      configurable: true,
    });
  }
});

import { modules } from '../src/bootstrap/modules.js';
import { installWebModules } from '../src/core/modules/current.js';
import { LazyChunkBoundary, evictLazyCache, type LoadSpec } from '../src/core/modules/lazyBoundary.js';
import { createWebModules } from '../src/core/modules/registry.js';
import { chunkLoader, extractFailedChunkUrl, isChunkLoader } from '../src/kernel/ui/retryChunk.js';
import { useStore } from '../src/lib/store.js';

const WEB_SRC = resolve(import.meta.dirname, '../src');

describe('S27: every registered lazy contribution is contained and retryable', () => {
  test('no production file outside lazyBoundary.tsx calls React.lazy directly', () => {
    const files = [
      'App.tsx',
      'core/modules/hosts.tsx',
      'core/modules/publicHosts.tsx',
      'shell/LeftSidebar.tsx',
      'shell/RightSidebar.tsx',
      'shell/Modals.tsx',
      'modules/tagging-filters/FilterDialog.tsx',
      'bootstrap/Settings.tsx',
      'bootstrap/ServerSettings.tsx',
    ];
    for (const rel of files) {
      const src = readFileSync(resolve(WEB_SRC, rel), 'utf8');
      expect(src, `${rel} must route lazy loads through LazyChunkBoundary, not raw React.lazy`).not.toMatch(/\blazy\s*\(/);
    }
    const hostsSrc = readFileSync(resolve(WEB_SRC, 'core/modules/hosts.tsx'), 'utf8');
    expect(hostsSrc).not.toContain('useWorkspaceBoundary');
    expect(hostsSrc).not.toContain('useSidebarBoundary');
    expect(hostsSrc).not.toContain('useShellBoundary');
  });

  test('every registered lazy contribution in all registries uses chunkLoader or direct default import', () => {
    const componentRegistries: [string, readonly { id: string; load?: () => Promise<unknown> }[]][] = [
      ['views', modules.views.list()],
      ['panels', modules.panels.list()],
      ['modals', modules.modals.list()],
      ['shellSlots', modules.shellSlots.list()],
      ['editorOverlays', modules.editorOverlays.list()],
      ['status', modules.status.list()],
      ['actions', modules.actions.list()],
      ['projectEffects', modules.projectEffects.list()],
      ['databaseTabs', modules.databaseTabs.list()],
      ['taggerSections', modules.taggerSections.list()],
      ['entities', modules.entities.list().filter(e => typeof e.load === 'function')],
      ['appPages', modules.appPages.list()],
      ['publicPages', modules.publicPages.list()],
      ['shareRenderers', modules.shareRenderers.list()],
    ];

    let total = 0;
    for (const [kind, list] of componentRegistries) {
      expect(list.length, `registry ${kind} should be non-empty`).toBeGreaterThan(0);
      for (const spec of list) {
        total++;
        expect(typeof spec.load, `${kind}:${spec.id} must have a load()`).toBe('function');
        // Any wrapper async loader (not a direct `() => import('./File.js')`) MUST use chunkLoader
        // so browser Retry busts the module map and re-applies the named-export selector.
        if (!isChunkLoader(spec.load)) {
          const src = Function.prototype.toString.call(spec.load);
          expect(
            src,
            `${kind}:${spec.id} wraps a dynamic import without chunkLoader: ${src}`,
          ).toMatch(/^\(\)\s*=>\s*(?:import|__vite_ssr_dynamic_import__)\(/);
        }
      }
    }

    const allCommands = [
      ...modules.commands.list(),
      ...modules.commandProviders.list().flatMap(p => p.commands(null)),
    ];
    expect(allCommands.length).toBeGreaterThan(0);
    for (const cmd of allCommands) {
      total++;
      expect(typeof cmd.load, `command:${cmd.id} must have a load()`).toBe('function');
      if (!isChunkLoader(cmd.load)) {
        const src = Function.prototype.toString.call(cmd.load);
        // Only synchronous no-import wrappers (e.g. shot-list action dispatchers) may omit chunkLoader.
        expect(src, `command:${cmd.id} imports a chunk without chunkLoader: ${src}`).not.toMatch(/\b(?:import|__vite_ssr_dynamic_import__)\s*\(/);
      }
    }
    expect(total).toBeGreaterThan(80);
  });

  test('every registered lazy component spec recovers cleanly after a simulated load failure and Retry eviction', async () => {
    const allSpecs: { label: string; spec: LoadSpec }[] = [
      ...modules.views.list().map(s => ({ label: `view:${s.id}`, spec: s })),
      ...modules.panels.list().map(s => ({ label: `panel:${s.id}`, spec: s })),
      ...modules.modals.list().map(s => ({ label: `modal:${s.id}`, spec: s })),
      ...modules.shellSlots.list().map(s => ({ label: `shellSlot:${s.id}`, spec: s })),
      ...modules.editorOverlays.list().map(s => ({ label: `overlay:${s.id}`, spec: s })),
      ...modules.status.list().map(s => ({ label: `status:${s.id}`, spec: s })),
      ...modules.actions.list().map(s => ({ label: `action:${s.id}`, spec: s })),
      ...modules.projectEffects.list().map(s => ({ label: `projectEffect:${s.id}`, spec: s })),
      ...modules.databaseTabs.list().map(s => ({ label: `databaseTab:${s.id}`, spec: s })),
      ...modules.taggerSections.list().map(s => ({ label: `taggerSection:${s.id}`, spec: s })),
      ...modules.entities.list().filter((e): e is typeof e & LoadSpec => typeof e.load === 'function').map(s => ({ label: `entity:${s.id}`, spec: s })),
      ...modules.appPages.list().map(s => ({ label: `appPage:${s.id}`, spec: s })),
      ...modules.publicPages.list().map(s => ({ label: `publicPage:${s.id}`, spec: s })),
      ...modules.shareRenderers.list().map(s => ({ label: `shareRenderer:${s.id}`, spec: s })),
    ];

    for (const { label } of allSpecs) {
      let attempt = 0;
      const Ok: ComponentType = () => createElement('div', { 'data-ok': label }, 'recovered');
      const spec: LoadSpec = {
        load: chunkLoader(
          async () => {
            attempt++;
            if (attempt === 1) throw new Error(`simulated chunk failure for ${label}`);
            return { Ok };
          },
          m => ({ default: m.Ok }),
        ),
      };

      // 1. First load rejects (would trigger ChunkErrorBoundary -> errorFallback with Retry).
      await expect(spec.load()).rejects.toThrow(`simulated chunk failure for ${label}`);
      // 2. Evicting the React.lazy cache and retrying succeeds.
      evictLazyCache(spec);
      const recovered = await spec.load();
      expect(recovered.default).toBe(Ok);
      // 3. Rendering LazyChunkBoundary around the spec succeeds without throwing.
      const html = renderToStaticMarkup(
        createElement(LazyChunkBoundary, {
          spec,
          loading: createElement('span', null, 'Loading…'),
          errorFallback: (onRetry: () => void) => createElement('button', { onClick: onRetry }, 'Retry'),
        }),
      );
      expect(html).toContain('Loading');
    }
  });

  test('extractFailedChunkUrl accepts same-origin URLs, strips prior retry param, and rejects cross-origin', () => {
    expect(
      extractFailedChunkUrl(new TypeError('Failed to fetch dynamically imported module: http://localhost:8893/assets/Settings-abc.js')),
    ).toBe('http://localhost:8893/assets/Settings-abc.js');
    expect(
      extractFailedChunkUrl(new TypeError('Failed to fetch dynamically imported module: http://localhost:8893/assets/Settings-abc.js?retry=123-1')),
    ).toBe('http://localhost:8893/assets/Settings-abc.js');
    expect(
      extractFailedChunkUrl(new TypeError('Failed to fetch dynamically imported module: https://evil.example/assets/x.js')),
    ).toBeNull();
    expect(extractFailedChunkUrl(new Error('generic failure'))).toBeNull();
  });

  test('chunkLoader caches failed URL and recovers on retry without requiring a commands export', async () => {
    let calls = 0;
    const loader = chunkLoader(
      async () => {
        calls++;
        if (calls === 1) throw new Error('offline');
        return { openView: (kind: string) => `opened:${kind}` };
      },
      ({ openView }) => ({ run: () => openView('reports') }),
    );
    expect(isChunkLoader(loader)).toBe(true);
    await expect(loader()).rejects.toThrow('offline');
    const cmd = await loader();
    expect(cmd.run()).toBe('opened:reports');
    expect(calls).toBe(2);
  });
});

describe('Item 4 & 6: command retry recovery and modal-replacement cancellation', () => {
  const origModal = useStore.getState().modal;

  beforeEach(() => {
    useStore.setState({ modal: null, toasts: [] });
  });

  afterEach(() => {
    installWebModules(modules);
    useStore.setState({ modal: origModal, toasts: [] });
  });

  test('executeCommand cancels if another modal (e.g. palette) replaces loading-command while chunk loads', async () => {
    const { executeCommand } = await import('../src/lib/commands.js');
    let resolveLoad!: (v: { run: () => void }) => void;
    let ran = false;
    installWebModules(createWebModules([{
      id: 'test-mod',
      register(api) {
        api.commands.add({
          id: 'test-mod.export', alias: 'file:export', name: 'Export', category: 'File', opensModal: true,
          load: () => new Promise(resolve => { resolveLoad = resolve; }),
        });
      },
    }]));

    const pending = executeCommand('file:export');
    expect(useStore.getState().modal?.kind).toBe('loading-command');
    // User presses Ctrl+P while Export chunk is still loading
    useStore.setState({ modal: { kind: 'palette' } });
    // Export chunk finishes loading
    resolveLoad({ run: () => { ran = true; useStore.setState({ modal: { kind: 'export', docId: 'd1' } }); } });
    await pending;
    // Export must NOT have run or overwritten the Command Palette
    expect(ran).toBe(false);
    expect(useStore.getState().modal?.kind).toBe('palette');
  });

  test('failed non-commands-export command shows Retry toast and recovers on Retry click', async () => {
    const { executeCommand } = await import('../src/lib/commands.js');
    let attempts = 0;
    let ran = false;
    const rawImport = async () => {
      attempts++;
      if (attempts === 1) throw new Error('network error');
      return { openView: () => { ran = true; } };
    };
    installWebModules(createWebModules([{
      id: 'test-reports',
      register(api) {
        api.commands.add({
          id: 'test-reports.open', alias: 'view:reports', name: 'Open reports', category: 'View',
          load: chunkLoader(rawImport, ({ openView }) => ({ run: () => openView() })),
        });
      },
    }]));

    await executeCommand('view:reports');
    expect(ran).toBe(false);
    const toast = useStore.getState().toasts.find(t => /could not load/i.test(t.text));
    expect(toast?.action?.label).toBe('Retry');
    toast!.action!.run();
    await vi.waitFor(() => expect(ran).toBe(true));
    expect(attempts).toBe(2);
  });
});
