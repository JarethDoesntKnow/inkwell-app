import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { installSharedModules } from '@inkwell/shared/modules';
import type { CommandSpec, WebModule } from '../src/core/modules/api.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    removeItem: (k: string) => { map.delete(k); },
    clear: () => { map.clear(); },
  };
}

function keyEvent(init: { key: string; code: string; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean; target?: Partial<HTMLElement> }) {
  return {
    key: init.key,
    code: init.code,
    ctrlKey: !!init.ctrlKey,
    metaKey: false,
    altKey: !!init.altKey,
    shiftKey: !!init.shiftKey,
    target: { tagName: 'DIV', isContentEditable: false, closest: () => null, ...init.target },
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  } as unknown as KeyboardEvent;
}

describe('lazy command synchronous input blocking (S25)', () => {
  beforeEach(() => {
    vi.resetModules();
    const storage = makeStorage();
    vi.stubGlobal('window', { innerWidth: 1440, addEventListener: () => {}, removeEventListener: () => {} });
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('location', { href: 'http://localhost/', origin: 'http://localhost', pathname: '/' });
    vi.stubGlobal('document', { activeElement: null, body: {}, querySelector: () => null, querySelectorAll: () => [] });
    vi.stubGlobal('navigator', { platform: 'Linux', onLine: true });
    installSharedModules();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('every registered lazy command blocks script input synchronously before load() resolves', async () => {
    const { createWebModules } = await import('../src/core/modules/registry.js');
    const { installWebModules } = await import('../src/core/modules/current.js');
    const { settingsModule } = await import('../src/bootstrap/settingsModule.js');
    const { webModules: generatedWebModules } = await import('../src/bootstrap/modules.generated.js');
    const { useStore } = await import('../src/lib/store.js');
    const { executeCommand, isCommandLoading } = await import('../src/lib/commands.js');

    const loaders = new Map<string, () => Promise<{ run(): void }>>();
    const wrapSpec = (spec: CommandSpec): CommandSpec => {
      const id = spec.alias || spec.id;
      return {
        ...spec,
        // Drop runtime-only DOM preconditions (like active ProseMirror selection) so EVERY
        // registered lazy command is exercised through executeCommand.
        when: undefined,
        load: () => loaders.get(id)!(),
      };
    };

    const wrappedModules: WebModule[] = [settingsModule, ...generatedWebModules].map(mod => ({
      ...mod,
      register(api) {
        mod.register({
          ...api,
          commands: { add: spec => api.commands.add(wrapSpec(spec)) },
          commandProviders: {
            add: provider => api.commandProviders.add({
              ...provider,
              commands: meta => provider.commands(meta).map(wrapSpec),
            }),
          },
        });
      },
    }));

    const modules = createWebModules(wrappedModules);
    installWebModules(modules);

    useStore.setState({
      modal: null,
      projectId: 'p1',
      activeDocId: 'd1',
      me: { id: 'u1', email: 'u@example.com', name: 'Owner', isAdmin: true, color: '#888' },
      projects: [{
        id: 'p1',
        name: 'Test Project',
        folder: '',
        ownerId: 'u1',
        hasPassword: false,
        groupId: null,
        groupRole: '',
        role: 'owner',
        revisionAdmin: true,
        updatedAt: 1,
        documents: [{ id: 'd1', parentId: null, kind: 'script', name: 'Script', sort: 0, updatedAt: 1 }],
      }],
    });

    const allSpecs: CommandSpec[] = [
      ...modules.commands.list(),
      ...modules.commandProviders.list().flatMap(provider => provider.commands(null)),
    ];
    expect(allSpecs.length).toBeGreaterThan(30);

    let checked = 0;
    for (const spec of allSpecs) {
      const id = spec.alias || spec.id;
      const runSpy = vi.fn();
      let gate = deferred<{ run(): void }>();
      loaders.set(id, () => gate.promise);

      // 1. Launching blocks synchronously before load() resolves, and cleans up after non-modal run.
      useStore.setState({ modal: null });
      const pending = executeCommand(id);
      expect(useStore.getState().modal?.kind, `${id} must set loading-command modal synchronously`).toBe('loading-command');
      expect(isCommandLoading(), `${id} must mark command loading synchronously`).toBe(true);
      expect(runSpy).not.toHaveBeenCalled();

      gate.resolve({ run: runSpy });
      await pending;
      expect(runSpy).toHaveBeenCalledTimes(1);
      expect(useStore.getState().modal, `${id} must release loading-command when no modal was opened`).toBeNull();
      expect(isCommandLoading()).toBe(false);

      // 2. Dismissing (Escape -> modal: null) while loading cancels the command.
      gate = deferred<{ run(): void }>();
      const cancelSpy = vi.fn();
      const cancelled = executeCommand(id);
      expect(useStore.getState().modal?.kind).toBe('loading-command');
      useStore.setState({ modal: null });
      gate.resolve({ run: cancelSpy });
      await cancelled;
      expect(cancelSpy, `${id} must not run after loading modal is dismissed`).not.toHaveBeenCalled();
      expect(isCommandLoading()).toBe(false);

      // 3. Opening a real modal inside loaded.run() preserves that modal without dropping to null.
      gate = deferred<{ run(): void }>();
      const opened = executeCommand(id);
      expect(useStore.getState().modal?.kind).toBe('loading-command');
      gate.resolve({ run: () => useStore.setState({ modal: { kind: 'shortcuts' } }) });
      await opened;
      expect(useStore.getState().modal, `${id} must keep modal opened by loaded.run()`).toEqual({ kind: 'shortcuts' });
      expect(isCommandLoading()).toBe(false);

      checked++;
    }

    expect(checked).toBe(allSpecs.length);
  });

  test('failed lazy command load releases loading-command modal and toasts retry', async () => {
    const { createWebModules } = await import('../src/core/modules/registry.js');
    const { installWebModules } = await import('../src/core/modules/current.js');
    const { useStore } = await import('../src/lib/store.js');
    const { executeCommand, isCommandLoading } = await import('../src/lib/commands.js');

    const gate = deferred<{ run(): void }>();
    const testModules = createWebModules([{
      id: 'test-fail-cmd',
      register(api) {
        api.commands.add({
          id: 'test-fail-cmd.failing',
          alias: 'test:failing',
          name: 'Failing command',
          category: 'Test',
          load: () => gate.promise,
        });
      },
    }]);
    installWebModules(testModules);

    const pending = executeCommand('test:failing');
    expect(useStore.getState().modal?.kind).toBe('loading-command');
    expect(isCommandLoading()).toBe(true);

    gate.reject(new Error('network error'));
    await pending;
    expect(useStore.getState().modal).toBeNull();
    expect(isCommandLoading()).toBe(false);
    expect(useStore.getState().toasts.some(t => t.text.includes('could not load'))).toBe(true);
  });

  test('opening palette over a loading non-modal command preserves both, while onCancel aborts it', async () => {
    const { createWebModules } = await import('../src/core/modules/registry.js');
    const { installWebModules } = await import('../src/core/modules/current.js');
    const { useStore } = await import('../src/lib/store.js');
    const { executeCommand, handleGlobalHotkey } = await import('../src/lib/commands.js');

    let gate = deferred<{ run(): void }>();
    const testModules = createWebModules([{
      id: 'test-overlay-cmd',
      register(api) {
        api.commands.add({
          id: 'test-overlay-cmd.open',
          alias: 'test:open',
          name: 'Open view',
          category: 'Test',
          hotkey: 'Mod-Alt-k',
          load: () => gate.promise,
        });
      },
    }]);
    installWebModules(testModules);

    // 1. Pressing Ctrl+P while Ctrl+Alt+K is loading keeps palette open AND lets Ctrl+Alt+K finish.
    const openSpy = vi.fn();
    const pending = executeCommand('test:open');
    expect(useStore.getState().modal?.kind).toBe('loading-command');
    handleGlobalHotkey(keyEvent({ key: 'p', code: 'KeyP', ctrlKey: true }));
    expect(useStore.getState().modal).toEqual({ kind: 'palette' });

    gate.resolve({ run: openSpy });
    await pending;
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(useStore.getState().modal).toEqual({ kind: 'palette' });

    // 2. Explicit Escape/onCancel on LoadingModal still aborts the loading command.
    useStore.setState({ modal: null });
    gate = deferred<{ run(): void }>();
    const cancelSpy = vi.fn();
    const cancelled = executeCommand('test:open');
    const modal = useStore.getState().modal;
    expect(modal?.kind).toBe('loading-command');
    if (modal?.kind === 'loading-command') modal.onCancel?.();
    useStore.setState({ modal: null });
    gate.resolve({ run: cancelSpy });
    await cancelled;
    expect(cancelSpy).not.toHaveBeenCalled();
  });

  test('rapid back-to-back non-modal hotkeys queue after load, while undo is dropped and modal commands discard queue', async () => {
    const { createWebModules } = await import('../src/core/modules/registry.js');
    const { installWebModules } = await import('../src/core/modules/current.js');
    const { useStore } = await import('../src/lib/store.js');
    const { handleGlobalHotkey, isCommandLoading } = await import('../src/lib/commands.js');

    let gateA = deferred<{ run(): void }>();
    let gateB = deferred<{ run(): void }>();
    const spyA = vi.fn();
    const spyB = vi.fn();
    const testModules = createWebModules([{
      id: 'test-queue-cmd',
      register(api) {
        api.commands.add({
          id: 'test-queue-cmd.first',
          alias: 'test:first',
          name: 'First',
          category: 'Test',
          hotkey: 'Mod-Alt-b',
          load: () => gateA.promise,
        });
        api.commands.add({
          id: 'test-queue-cmd.second',
          alias: 'test:second',
          name: 'Second',
          category: 'Test',
          hotkey: 'Mod-Alt-m',
          load: () => gateB.promise,
        });
      },
    }]);
    installWebModules(testModules);

    // 1. Ctrl+Alt+B followed immediately by Ctrl+Alt+M runs B once A finishes without opening a modal.
    handleGlobalHotkey(keyEvent({ key: 'b', code: 'KeyB', ctrlKey: true, altKey: true }));
    expect(isCommandLoading()).toBe(true);
    const secondEv = keyEvent({ key: 'm', code: 'KeyM', ctrlKey: true, altKey: true });
    handleGlobalHotkey(secondEv);
    expect(secondEv.preventDefault).toHaveBeenCalled();
    expect(spyB).not.toHaveBeenCalled();

    gateA.resolve({ run: spyA });
    await vi.waitFor(() => expect(spyA).toHaveBeenCalledTimes(1));
    expect(isCommandLoading()).toBe(true);
    gateB.resolve({ run: spyB });
    await vi.waitFor(() => expect(spyB).toHaveBeenCalledTimes(1));
    expect(isCommandLoading()).toBe(false);

    // 2. Ctrl+Z during lazy load is blocked and never queued.
    gateA = deferred<{ run(): void }>();
    handleGlobalHotkey(keyEvent({ key: 'b', code: 'KeyB', ctrlKey: true, altKey: true }));
    const undoEv = keyEvent({ key: 'z', code: 'KeyZ', ctrlKey: true });
    handleGlobalHotkey(undoEv);
    expect(undoEv.preventDefault).toHaveBeenCalled();
    gateA.resolve({ run: () => {} });
    await vi.waitFor(() => expect(isCommandLoading()).toBe(false));
    expect(useStore.getState().modal).toBeNull();

    // 3. If the first command opens a real modal, any queued command is discarded.
    gateA = deferred<{ run(): void }>();
    gateB = deferred<{ run(): void }>();
    const droppedSpy = vi.fn();
    handleGlobalHotkey(keyEvent({ key: 'b', code: 'KeyB', ctrlKey: true, altKey: true }));
    handleGlobalHotkey(keyEvent({ key: 'm', code: 'KeyM', ctrlKey: true, altKey: true }));
    gateA.resolve({ run: () => useStore.setState({ modal: { kind: 'shortcuts' } }) });
    gateB.resolve({ run: droppedSpy });
    await vi.waitFor(() => expect(isCommandLoading()).toBe(false));
    expect(useStore.getState().modal).toEqual({ kind: 'shortcuts' });
    expect(droppedSpy).not.toHaveBeenCalled();
  });

  test('loading sidebar panel blocks undo and script-mutating hotkeys without dropping non-mutating panel commands (S28)', async () => {
    const { createWebModules } = await import('../src/core/modules/registry.js');
    const { installWebModules } = await import('../src/core/modules/current.js');
    const { handleGlobalHotkey } = await import('../src/lib/commands.js');

    const elementSpy = vi.fn();
    const commentSpy = vi.fn();
    const testModules = createWebModules([{
      id: 'test-panel-load-hotkeys',
      register(api) {
        api.commands.add({
          id: 'test-panel-load-hotkeys.scene',
          alias: 'element:scene',
          name: 'Scene Heading',
          category: 'Element',
          hotkey: 'Mod-Alt-1',
          load: async () => ({ run: elementSpy }),
        });
        api.commands.add({
          id: 'test-panel-load-hotkeys.comment',
          alias: 'edit:comment',
          name: 'Add comment',
          category: 'Edit',
          hotkey: 'Mod-Alt-m',
          load: async () => ({ run: commentSpy }),
        });
      },
    }]);
    installWebModules(testModules);

    const loadingEl = {
      tagName: 'DIV',
      isContentEditable: false,
      getClientRects: () => [{ width: 100, height: 20 }],
      closest: (sel: string) => sel.includes('[data-panel-loading]') ? loadingEl : null,
    } as unknown as HTMLElement;
    vi.stubGlobal('document', {
      activeElement: loadingEl,
      body: {},
      querySelector: () => null,
      querySelectorAll: (sel: string) => sel.includes('[data-panel-loading]') ? [loadingEl] : [],
    });

    // Script-mutating hotkeys (Ctrl+Z, Ctrl+Alt+1) are blocked while a sidebar panel loads.
    const undoEv = keyEvent({ key: 'z', code: 'KeyZ', ctrlKey: true, target: loadingEl });
    handleGlobalHotkey(undoEv);
    expect(undoEv.preventDefault).toHaveBeenCalled();

    const elemEv = keyEvent({ key: '1', code: 'Digit1', ctrlKey: true, altKey: true, target: loadingEl });
    handleGlobalHotkey(elemEv);
    expect(elemEv.preventDefault).toHaveBeenCalled();
    expect(elementSpy).not.toHaveBeenCalled();

    // Non-mutating panel command (Ctrl+Alt+M after Ctrl+Alt+B) still runs.
    const commentEv = keyEvent({ key: 'm', code: 'KeyM', ctrlKey: true, altKey: true, target: loadingEl });
    handleGlobalHotkey(commentEv);
    expect(commentEv.preventDefault).toHaveBeenCalled();
    await vi.waitFor(() => expect(commentSpy).toHaveBeenCalledTimes(1));
  });
});
