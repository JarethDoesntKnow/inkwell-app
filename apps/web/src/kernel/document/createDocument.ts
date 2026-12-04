import { api } from '../../lib/api.js';
import { useStore } from '../../lib/store.js';
import { refreshProject } from './refreshProject.js';

const s = useStore.getState;

export async function newDocument(kind: 'script' | 'notes' | 'mindmap' | 'folder', parentId: string | null = null, template?: string, name?: string) {
  const pid = s().projectId;
  if (!pid) return s().set({ modal: { kind: 'newproject' } });
  const r = await api<{ document: { id: string; kind: string } }>(`projects/${pid}/docs`, { body: { kind, parentId, template, name } });
  await refreshProject();
  if (kind !== 'folder') s().openTab({ kind: kind === 'notes' ? 'notes' : kind === 'mindmap' ? 'mindmap' : 'script', docId: r.document.id });
  return r.document;
}
