import { beginLazyLoading, isLazyLoading } from '../kernel/ui/lazyLoading.js';
import { extractFailedChunkUrl, isChunkLoader, retryChunk } from '../kernel/ui/retryChunk.js';
import { getOpenModalCount, restoreFocus } from '../kernel/ui/ModalFrame.js';
import { canEdit } from '../kernel/editor/activeScript.js';
import { activeMeta } from '../kernel/editor/activeScript.js';
import { useEffect } from 'react';
import type { EditorView } from 'prosemirror-view';
import { TextSelection } from 'prosemirror-state';
import { useStore, allLeaves, type Modal } from './store.js';
import { api } from './api.js';
import { peek } from '../kernel/sync/connections.js';
import { linePosById } from '../kernel/editor/lines.js';
import { viewsFor } from '../kernel/editor/registry.js';
import { webModules } from '../core/modules/current.js';
import { runViewHistory } from '../core/modules/history.js';
import { scriptHistory } from '../kernel/editor/undo.js';

import type { Command } from '../core/modules/api.js';

/** True while Settings → Hotkeys is recording a key combination (global shortcuts pause). */
export const hotkeyRecording = { active: false };

let loadingCommands = 0;
let pendingCommandAfterLoad: string | null = null;

/** Commands that mutate the screenplay and must never fire while a lazy sidebar panel or overlay is loading. */
const SCRIPT_MUTATING_COMMANDS = new Set([
  'edit:undo',
  'edit:redo',
  'edit:dual',
  'edit:pagebreak',
  'edit:lock-line',
  'breakdown:tag',
]);

/** True while any lazy command chunk is being loaded. */
export function isCommandLoading(): boolean {
  return loadingCommands > 0;
}

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

export function displayKey(k?: string): string {
  if (!k) return '';
  return k
    .split('-')
    .map((p) => (p === 'Mod' ? (isMac ? '⌘' : 'Ctrl') : p === 'Alt' ? (isMac ? '⌥' : 'Alt') : p === 'Shift' ? (isMac ? '⇧' : 'Shift') : p === 'Ctrl' ? (isMac ? '⌃' : 'Ctrl') : p.length === 1 ? p.toUpperCase() : p))
    .join(isMac ? '' : '+');
}

export function eventToKey(e: KeyboardEvent): string {
  const parts: string[] = [];
  const mod = isMac ? e.metaKey : e.ctrlKey;
  if (mod) parts.push('Mod');
  if (isMac && e.ctrlKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  let k = e.key;
  if (/^Digit\d$/.test(e.code)) k = e.code.slice(5);
  else if (/^Key[A-Z]$/.test(e.code)) k = e.code.slice(3).toLowerCase();
  else if (e.code === 'Backslash') k = '\\';
  else if (e.code === 'Slash') k = '/';
  else if (e.code === 'Comma') k = ',';
  else if (e.code === 'Equal') k = '=';
  else if (e.code === 'Minus') k = '-';
  else if (e.code === 'BracketLeft') k = '[';
  else if (e.code === 'BracketRight') k = ']';
  else if (k.length === 1) k = k.toLowerCase();
  if (['Control', 'Meta', 'Alt', 'Shift'].includes(k)) return '';
  parts.push(k === '-' ? 'Minus' : k);
  return parts.join('-');
}


const s = () => useStore.getState();
const view = (): EditorView | null => s().activeView;
const docId = () => s().activeDocId;
const project = () => s().projects.find((p) => p.id === s().projectId);

/** Keyboard undo follows the focused cards pane, even if a hidden editor last published a cursor. */
function historyConnection() {
  const state = s();
  const focusedCard = document.activeElement?.closest<HTMLElement>('[data-card-document]')?.dataset.cardDocument;
  const leaf = allLeaves(state.layout).find(l => l.id === state.activeLeaf);
  const tab = leaf?.tabs.find(t => t.id === leaf.active);
  if (!tab || !['script', 'cards', 'canvas'].includes(tab.kind)) return undefined;
  const id = (tab.kind === 'cards' ? focusedCard : null) || tab.docId;
  return id ? peek(`doc:${id}`) : undefined;
}




export function goToLine(lineId: string) {
  const v = view();
  if (!v) return;
  const p = linePosById(v.state.doc, lineId);
  if (p < 0) return;
  v.dispatch(v.state.tr.setSelection(TextSelection.create(v.state.doc, p + 1)).scrollIntoView());
  v.focus();
}

function commandList(beforeRun?: () => boolean): Command[] {
  const cmds: Command[] = [
    { id: 'app:palette', legacyOrder: 1, name: 'Open command palette', category: 'App', hotkey: 'Mod-p', global: true, run: () => s().set({ modal: { kind: 'palette' } }) },
    { id: 'app:switcher', legacyOrder: 2, name: 'Quick switcher: open document', category: 'App', hotkey: 'Mod-o', global: true, run: () => s().set({ modal: { kind: 'switcher' } }) },
    { id: 'app:settings', legacyOrder: 3, name: 'Open settings', category: 'App', hotkey: 'Mod-,', global: true, run: () => s().set({ modal: { kind: 'settings' } }) },
    { id: 'app:shortcuts', legacyOrder: 4, name: 'Show keyboard shortcuts', category: 'App', hotkey: 'Mod-/', global: true, run: () => s().set({ modal: { kind: 'shortcuts' } }) },
    { id: 'app:toggle-left', legacyOrder: 5, name: 'Toggle left sidebar', category: 'App', hotkey: 'Mod-\\', global: true, run: () => s().set({ leftOpen: !s().leftOpen }) },
    { id: 'app:toggle-right', legacyOrder: 6, name: 'Toggle right sidebar', category: 'App', hotkey: 'Mod-Shift-\\', global: true, run: () => s().set({ rightOpen: !s().rightOpen }) },
    { id: 'app:logout', legacyOrder: 16, name: 'Sign out', category: 'App', when: () => !s().me?.localProfile, run: async () => { await api('auth/logout', { body: {} }); location.href = '/login'; } },
    { id: 'view:split', legacyOrder: 37, name: 'Split current tab to the right', category: 'View', hotkey: 'Mod-Alt-\\', run: () => {
        // Copy the complete saved view into the adjacent pane.
        const st = s();
        const leaf = allLeaves(st.layout).find((l) => l.id === st.activeLeaf);
        const tab = leaf?.tabs.find((t) => t.id === leaf.active);
        if (tab) {
          const { id: _id, ...copy } = tab;
          void _id;
          st.openTab(copy, { split: 'row' });
        } else if (docId()) st.openTab({ kind: 'script', docId: docId()! }, { split: 'row' });
      } },
    { id: 'view:focus', legacyOrder: 46, name: 'Toggle focus / distraction-free mode', category: 'View', hotkey: 'Mod-Shift-Enter', global: true, run: () => { const on = !s().prefs.focusMode; s().setPrefs({ focusMode: on }); if (on) document.documentElement.requestFullscreen?.().catch(() => undefined); else if (document.fullscreenElement) void document.exitFullscreen(); } },
    { id: 'view:zoom-in', legacyOrder: 49, name: 'Zoom in', category: 'View', hotkey: 'Mod-=', run: () => s().setPrefs({ zoom: Math.min(2, Math.round((s().prefs.zoom + 0.1) * 10) / 10) }) },
    { id: 'view:zoom-out', legacyOrder: 50, name: 'Zoom out', category: 'View', hotkey: 'Mod-Minus', run: () => s().setPrefs({ zoom: Math.max(0.5, Math.round((s().prefs.zoom - 0.1) * 10) / 10) }) },
    { id: 'view:zoom-reset', legacyOrder: 51, name: 'Reset zoom', category: 'View', hotkey: 'Mod-0', run: () => s().setPrefs({ zoom: 1 }) },
    { id: 'edit:undo', legacyOrder: 54, name: 'Undo', category: 'Edit', hotkey: 'Mod-z', run: () => { if (runViewHistory(webModules(), 'undo')) return; const c = historyConnection(); if (c && canEdit() && !c.readOnly) scriptHistory(c.ydoc).undo(); } },
    { id: 'edit:redo', legacyOrder: 55, name: 'Redo', category: 'Edit', hotkey: 'Mod-Shift-z', run: () => { if (runViewHistory(webModules(), 'redo')) return; const c = historyConnection(); if (c && canEdit() && !c.readOnly) scriptHistory(c.ydoc).redo(); } },
  ];
  const descriptors = [
    ...webModules().commands.list(),
    ...webModules().commandProviders.list().flatMap(provider => provider.commands(activeMeta())),
  ];
  const contributed = descriptors.map(c => ({
    ...c,
    when: c.when ? () => c.when!(commandContext()) : undefined,
    id: c.alias || c.id,
    run: async () => {
      if (c.when && !c.when(commandContext())) return;
      // Block script input synchronously before awaiting any lazy command chunk,
      // regardless of launch channel (hotkey, ribbon/toolbar button, context menu, palette).
      const curModal = s().modal;
      const opener = curModal?.kind === 'loading-command'
        ? curModal.opener ?? null
        : (typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null);
      let cancelled = false;
      const ownedModal: Modal = !beforeRun && (!curModal || curModal.kind === 'loading-command')
        ? {
            kind: 'loading-command',
            id: c.alias || c.id,
            opener,
            onCancel: () => {
              cancelled = true;
              pendingCommandAfterLoad = null;
            },
          }
        : null;
      const releaseOwned = () => {
        if (ownedModal && s().modal === ownedModal) {
          s().set({ modal: null });
          if (typeof document !== 'undefined') {
            const loadingTarget = document.querySelector<HTMLElement>('[data-panel-loading], [data-overlay-loading], [data-view-loading]');
            if (loadingTarget) loadingTarget.focus({ preventScroll: true });
            else if (opener && document.activeElement === document.body) restoreFocus(opener);
          }
        }
      };
      const finishLoading = beginLazyLoading();
      loadingCommands++;
      if (ownedModal) s().set({ modal: ownedModal });
      let loaded;
      try {
        const failed = import.meta.env.DEV && failedCommandImports.get(c);
        if (failed && !isChunkLoader(c.load)) {
          const url = new URL(failed, location.href);
          const module = await retryChunk(url);
          loaded = Array.isArray(module.commands)
            ? module.commands.find((command: Command) => command.id === (c.alias || c.id))
            : undefined;
          if (!loaded) throw new Error('Command unavailable');
          failedCommandImports.delete(c);
        } else {
          loaded = await c.load();
        }
      } catch (error) {
        releaseOwned();
        pendingCommandAfterLoad = null;
        if (import.meta.env.DEV && !isChunkLoader(c.load)) {
          const url = extractFailedChunkUrl(error);
          if (url) failedCommandImports.set(c, url);
        }
        throw error;
      } finally {
        loadingCommands--;
        finishLoading();
      }
      const modalReplaced = !!ownedModal && s().modal !== ownedModal;
      // Cancel if explicitly dismissed/cleared to null, or if a modal-opening command's
      // loading placeholder was replaced by another modal (e.g. Ctrl+P while Export loads).
      if (cancelled || (ownedModal && s().modal === null) || (modalReplaced && c.opensModal)) {
        pendingCommandAfterLoad = null;
        return;
      }
      let result: unknown;
      if ((!c.when || c.when(commandContext())) && (!('when' in loaded) || typeof loaded.when !== 'function' || loaded.when()) && (beforeRun?.() ?? true)) {
        const preservedModal = modalReplaced ? s().modal : null;
        try {
          result = loaded.run();
          // Defense-in-depth: even if an unannotated lazy command writes a store modal after
          // the user opened another modal in the meantime, never overwrite the user's modal.
          if (preservedModal && s().modal !== preservedModal) {
            s().set({ modal: preservedModal });
          }
        } finally {
          releaseOwned();
        }
      } else {
        releaseOwned();
      }
      if (loadingCommands === 0 && pendingCommandAfterLoad) {
        const nextId = pendingCommandAfterLoad;
        pendingCommandAfterLoad = null;
        const modalOpen = !!s().modal || (typeof document !== 'undefined' && !!document.querySelector('[aria-modal="true"]:not(.loading-modal)'));
        if (!modalOpen) void executeCommand(nextId);
      }
      return await result;
    },
  }));
  const builtIn = beforeRun ? cmds.map(command => ({
    ...command, run: () => { if (beforeRun()) return command.run(); },
  })) : cmds;
  return [...builtIn, ...contributed].sort((a, b) => (a.legacyOrder ?? Infinity) - (b.legacyOrder ?? Infinity));
}

function commandContext() {
 const st = s(); const leaf = allLeaves(st.layout).find(l => l.id === st.activeLeaf); const tab = leaf?.tabs.find(t => t.id === leaf.active);
 return { projectId: st.projectId, docId: st.activeDocId, activeTab: tab ? { ...tab, payload: tab.payload ?? tab, version: tab.version ?? 0 } : null, canEdit: canEdit(), projectRole: project()?.role, isAdmin: !!st.me?.isAdmin };
}
const failedCommandImports = new WeakMap<object, string>();
export async function executeCommand(id: string, beforeRun?: () => boolean): Promise<unknown> {
 const registered = webModules().commands.get(id);
 const c = commandList(beforeRun).find(c => c.id === (registered?.alias || id));
 try {
   if (c && isLazyLoading() && (SCRIPT_MUTATING_COMMANDS.has(c.id) || c.category === 'Element')) return;
   if (c && (!c.when || c.when())) return await c.run();
 } catch {
   const msg = 'This command could not load. Check your connection and try again.';
   s().toast(msg, 'error', { label: 'Retry', run: () => { s().set({ toasts: s().toasts.filter(t => t.text !== msg) }); void executeCommand(id); } });
 }
}
export function buildCommands(): Command[] { return commandList().map(c => ({ ...c, run: () => executeCommand(c.id) })); }

export function effectiveHotkey(c: Command): string | undefined {
  const o = s().prefs.hotkeys[c.id];
  return o === '' ? undefined : o || c.hotkey;
}

export function handleGlobalHotkey(e: KeyboardEvent) {
  if (hotkeyRecording.active) return;
  const curModal = s().modal;
  const otherModal = (!!curModal && curModal.kind !== 'loading-command')
    || (typeof document !== 'undefined' && !!document.querySelector('[aria-modal="true"]:not(.loading-modal)'))
    || getOpenModalCount() > (curModal?.kind === 'loading-command' ? 1 : 0);
  const loadingOnly = isCommandLoading() && !otherModal;
  const scriptLoading = isLazyLoading();
  // While a dialog is open or loading, only app-level commands (palette, switcher, settings,
  // sidebars) apply. They never edit the script, and the workspace stays inert.
  const dialog = otherModal || loadingOnly;
  const key = eventToKey(e);
  if (!key || (!e.ctrlKey && !e.metaKey && !e.altKey && !/^F\d+$/.test(key))) return;
  const t = e.target as HTMLElement | null;
  // Text inputs and loading views only allow global shortcuts; loading sidebar panels and
  // overlays block script mutations while still letting non-mutating panel/view commands run.
  const typing = !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || !!t.closest?.('[data-view-loading]') ||
    (t.isContentEditable && !t.closest?.('.pm-script')));
  // Never let Ctrl+Z / Ctrl+Shift+Z (app or browser native contenteditable undo) fire while a lazy panel or overlay is loading.
  if (scriptLoading && (key.toLowerCase() === 'mod-z' || key.toLowerCase() === 'mod-shift-z')) {
    e.preventDefault();
    e.stopPropagation();
    return;
  }
  for (const c of buildCommands()) {
    const hk = effectiveHotkey(c);
    if (!hk || hk.toLowerCase() !== key.toLowerCase() || (typing && !c.global)) continue;
    if (c.when && !c.when()) continue;
    if (scriptLoading && (SCRIPT_MUTATING_COMMANDS.has(c.id) || c.category === 'Element')) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (!dialog || (c.global && c.id.startsWith('app:'))) {
      if (c.global && c.id.startsWith('app:')) pendingCommandAfterLoad = null;
      e.preventDefault();
      e.stopPropagation();
      void c.run();
      return;
    }
    if (loadingOnly) {
      e.preventDefault();
      e.stopPropagation();
      // Queue a rapid follow-up command (e.g. Ctrl+Alt+B then Ctrl+Alt+M) so it runs once
      // the in-flight lazy command finishes — unless it opens a modal or is cancelled.
      // Never queue undo/redo during a lazy load.
      if (c.id !== 'edit:undo' && c.id !== 'edit:redo') pendingCommandAfterLoad = c.id;
      return;
    }
  }
}

/** App-wide keyboard shortcuts (used by the workspace and the admin page). */
export function useGlobalHotkeys() {
  useEffect(() => {
    window.addEventListener('keydown', handleGlobalHotkey, true);
    return () => window.removeEventListener('keydown', handleGlobalHotkey, true);
  }, []);
}

/** Outside the workspace (admin page) only app-level commands make sense. */
export function useAdminHotkeys() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (hotkeyRecording.active) return;
      const key = eventToKey(e);
      if (!key) return;
      const c = buildCommands().find((x) => x.id.startsWith('app:') && effectiveHotkey(x)?.toLowerCase() === key.toLowerCase());
      if (!c) return;
      e.preventDefault();
      void c.run();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
}

/** Subscribe to a document's open editors. */
export function activeEditors(docId: string) {
  return viewsFor(docId);
}
