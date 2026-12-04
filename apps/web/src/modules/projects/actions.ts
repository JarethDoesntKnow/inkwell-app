import { removeDeletedDocuments } from '../../kernel/document/removeDeletedDocuments.js';
import { refreshProject, refreshProjects } from '../../kernel/document/refreshProject.js';
import { api, ApiError } from '../../lib/api.js';
import { useStore } from '../../lib/store.js';
import { navigate } from '../../kernel/navigation/location.js';

const s = useStore.getState;

type ProjectSummary = ReturnType<typeof s>['projects'][number];
type DocSummaryT = ProjectSummary['documents'][number];
const kindLabel = (k: string) => (k === 'notes' ? 'note' : k === 'mindmap' ? 'mind map' : k);

/** Ask, then delete a document (folders take their contents) and close its tabs everywhere. */
export function deleteDocument(d: DocSummaryT, opener?: HTMLElement) {
  s().set({
    modal: {
      kind: 'confirm',
      opener,
      title: `Delete “${d.name}”?`,
      body: d.kind === 'folder' ? 'The folder and everything inside it will be deleted for everyone in this project.' : `This ${kindLabel(d.kind)} will be deleted for everyone in this project.`,
      danger: true,
      okLabel: 'Delete',
      onOk: async () => {
        try {
          const r = await api<{ deleted?: string[] }>(`docs/${d.id}`, { method: 'DELETE' });
          removeDeletedDocuments(r.deleted || [d.id]);
          s().toast(`Deleted “${d.name}”.`, 'success');
          void refreshProjects().catch(() => undefined);
        } catch (error) {
          s().toast(error instanceof ApiError && error.status === 0 ? 'Could not confirm deletion. Reconnect and check before trying again.' : error instanceof Error ? error.message : 'Could not delete the document.', 'error');
        }
      },
    },
  });
}

/** Ask, then delete a project (owners only) and go back to the project list if it was open. */
export function deleteProject(p: ProjectSummary) {
  if (p.role !== 'owner') return s().toast('Only the project owner can delete it.');
  const n = p.documents.filter((d) => d.kind !== 'folder').length;
  s().set({
    modal: {
      kind: 'confirm',
      title: `Delete project “${p.name}”?`,
      body: `The project and its ${n === 1 ? 'document' : `${n} documents`} will be deleted for you and everyone it is shared with.`,
      danger: true,
      okLabel: 'Delete project',
      onOk: async () => {
        try {
          await api(`projects/${p.id}`, { method: 'DELETE' });
          useStore.setState({ projects: s().projects.filter(project => project.id !== p.id) });
          if (s().projectId === p.id) navigate('/');
          s().toast(`Deleted project “${p.name}”.`, 'success');
          void refreshProjects().catch(() => undefined);
        } catch (error) {
          s().toast(error instanceof ApiError && error.status === 0 ? 'Could not confirm deletion. Reconnect and check before trying again.' : error instanceof Error ? error.message : 'Could not delete the project.', 'error');
        }
      },
    },
  });
}
