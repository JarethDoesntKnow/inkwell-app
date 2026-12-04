import { allLeaves, useStore } from '../../lib/store.js';
import { restoreFocus } from '../ui/ModalFrame.js';

export function removeDeletedDocuments(docIds: readonly string[]) {
  const gone = new Set(docIds);
  const state = useStore.getState();
  const tabs = allLeaves(state.layout).flatMap(leaf => leaf.tabs)
    .filter(tab => tab.docId && gone.has(tab.docId));
  if (!tabs.length && !state.projects.some(project => project.documents.some(doc => gone.has(doc.id)))) return;

  for (const tab of tabs) state.closeTab(tab.id);
  useStore.setState(current => ({
    projects: current.projects.map(project => ({
      ...project, documents: project.documents.filter(doc => !gone.has(doc.id)),
    })),
    ...(current.activeDocId && gone.has(current.activeDocId) ? { activeDocId: null, activeView: null } : {}),
  }));
  requestAnimationFrame(() => {
    if (useStore.getState().projectId === state.projectId && document.activeElement === document.body) restoreFocus(null);
  });
}
