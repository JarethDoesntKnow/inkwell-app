import { openView } from '../../core/modules/navigation.js';
import { findLeaf, saveLayout, useStore } from '../../lib/store.js';

export function openStoryboard(docId = useStore.getState().activeDocId, shotId?: string, frameId?: string) {
  if (!docId) return;
  const state = useStore.getState();
  const layout = structuredClone(state.layout);
  const tab = findLeaf(layout, state.activeLeaf)?.tabs.find(tab => tab.kind === 'storyboard.view' && tab.docId === docId);
  if (!tab) return openView({ kind: 'storyboard.view', payload: { docId, shotId, frameId } });
  if (shotId !== undefined || frameId !== undefined) {
    const prev = (tab.payload ?? {}) as Record<string, unknown>;
    tab.payload = {
      ...prev,
      docId,
      ...(shotId !== undefined ? { shotId } : {}),
      ...(frameId !== undefined ? { frameId } : {}),
    };
    useStore.setState({ layout });
    saveLayout(state.projectId, layout);
  }
  state.activateTab(state.activeLeaf, tab.id);
}

export function openShotFromStoryboard(docId: string, shotId?: string) {
  const state = useStore.getState();
  const layout = structuredClone(state.layout);
  const tab = findLeaf(layout, state.activeLeaf)?.tabs.find(tab => tab.kind === 'shot-list.view' && tab.docId === docId);
  if (!tab) return openView({ kind: 'shot-list.view', payload: { docId, shotId } });
  if (shotId) {
    tab.payload = { ...tab.payload as object, docId, shotId };
    useStore.setState({ layout });
    saveLayout(state.projectId, layout);
  }
  state.activateTab(state.activeLeaf, tab.id);
}
