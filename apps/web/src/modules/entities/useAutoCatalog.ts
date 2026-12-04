import { useEffect } from 'react';
import { useDoc } from '../../kernel/sync/useDoc.js';
import { useYJson } from '../../lib/hooks.js';
import { useProjectDocuments } from '../../lib/projectDocuments.js';
import { useStore } from '../../lib/store.js';
import { addDetectedCatalog, detectCatalogNames } from './catalog.js';

export function useAutoCatalog() {
  const project = useStore((s) => s.projects.find((p) => p.id === s.projectId));
  const projectConn = useDoc(project ? `project:${project.id}` : null);
  const settings = useYJson<{ autoAddScriptEntries?: boolean }>(projectConn?.ydoc.getMap('settings'), {});
  const documents = useProjectDocuments();
  const canEdit = ['owner', 'editor'].includes(project?.role || '') && !projectConn?.readOnly;
  useEffect(() => {
    if (!projectConn || !canEdit || settings.autoAddScriptEntries === false) return;
    let timer: ReturnType<typeof setTimeout>;
    const sync = () => {
      if (projectConn.readOnly || (!['synced', 'readonly'].includes(projectConn.state) && !projectConn.localLoaded)) return;
      const names = { characters: [] as string[], locations: [] as string[] };
      for (const item of documents) {
        if (!item.ready || !item.script) continue;
        const view = useStore.getState().activeView;
        const editing =
          view?.hasFocus() && useStore.getState().activeDocId === item.doc.id ? (view.state.selection.$from.parent.attrs.id as string) : undefined;
        const found = detectCatalogNames(item.script, editing);
        names.characters.push(...found.characters);
        names.locations.push(...found.locations);
      }
      addDetectedCatalog(projectConn.ydoc, names);
    };
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(sync, 1200);
    };
    schedule();
    document.addEventListener('focusout', schedule);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('focusout', schedule);
    };
  }, [projectConn, canEdit, settings.autoAddScriptEntries, documents]);
}
