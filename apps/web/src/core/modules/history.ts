import { savedViewPayload } from './persistence.js';
import type { HistoryTarget, WebRegistries, ViewSpec } from './api.js';
import { useStore, allLeaves } from '../../lib/store.js';
import { peek } from '../../kernel/sync/connections.js';
const pending = new WeakMap<ViewSpec<unknown>, ReturnType<NonNullable<ViewSpec<unknown>['loadHistory']>>>();
export function runViewHistory(registries: WebRegistries, action: 'undo' | 'redo'): boolean {
  const state = useStore.getState();
  const leaf = allLeaves(state.layout).find(l => l.id === state.activeLeaf);
  const tab = leaf?.tabs.find(t => t.id === leaf.active);
  const spec = registries.views.list().find(v => v.id === tab?.kind || v.aliases?.includes(tab?.kind || ''));
  if (!tab || (!spec?.history && !spec?.loadHistory)) return false;
  const focused = typeof document === 'undefined' ? null : document.activeElement as HTMLElement | null;
  if (focused?.matches('input,textarea,[contenteditable="true"]') && !focused.closest('.pm-script')) return true;
  const projectId = state.projectId;
  const connection = projectId ? peek(`project:${projectId}`) : undefined;
  const allowed = () => {
    const now = useStore.getState();
    const active = allLeaves(now.layout).find(l => l.id === now.activeLeaf);
    return (typeof document === 'undefined' || document.activeElement === focused) && now.projectId === projectId && now.activeLeaf === leaf?.id && active?.active === tab.id && connection === (projectId ? peek(`project:${projectId}`) : undefined) && !connection?.readOnly && ['owner', 'editor'].includes(now.projects.find(p => p.id === projectId)?.role || '');
  };
  if (!allowed()) return true;
  const context = () => {
    const payload = savedViewPayload(spec, tab);
    return { projectId, docId: tab.docId || null, activeTab: { ...tab, version: tab.version ?? 0, payload }, canEdit: true, payload };
  };
  const onError = () => useStore.getState().toast('History could not load.', 'error');
  const apply = (target: HistoryTarget | null | Promise<HistoryTarget | null>) => {
    if (target instanceof Promise) return target.then(resolved => { if (allowed()) resolved?.[action](); });
    if (allowed()) target?.[action]();
  };
  if (spec.history) {
    // The current view can commit the action before the next input changes tabs.
    try { void apply(spec.history(context()))?.catch(onError); }
    catch { onError(); }
    return true;
  }
  let load = pending.get(spec);
  if (!load) { load = spec.loadHistory!(); pending.set(spec, load); void load.catch(() => pending.delete(spec)); }
  void load.then(provider => {
    if (!allowed()) return;
    return apply(provider.target(context()));
  }).catch(onError);
  return true;
}
