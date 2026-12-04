import { newDocument } from '../../kernel/document/createDocument.js';
import type { Command } from '../../core/modules/api.js';
import { navigate } from '../../kernel/navigation/location.js';
import { prompt } from '../../kernel/ui/prompt.js';
import { deleteDocument, deleteProject } from './actions.js';
import { useStore } from '../../lib/store.js';

const s = useStore.getState;
const docId = () => useStore.getState().activeDocId;
const project = () => s().projects.find(p => p.id === s().projectId);
const canEdit = () => ['owner', 'editor'].includes(project()?.role || '');

export const commands: Command[] = [
  { id: 'app:home', name: 'Go to all projects', category: 'App', run: () => navigate('/') },
  { id: 'app:new-project', name: 'New project…', category: 'App', run: () => s().set({ modal: { kind: 'newproject' } }) },
  { id: 'app:delete-project', name: 'Delete this project…', category: 'App', when: () => project()?.role === 'owner', run: () => { const p = project(); if (p) deleteProject(p); } },
  { id: 'file:new-script', name: 'New script', category: 'File', hotkey: 'Mod-Alt-n', global: true, run: () => void newDocument('script') },
  { id: 'file:new-note', name: 'New note', category: 'File', hotkey: 'Mod-Shift-Alt-n', run: () => void newDocument('notes') },
  { id: 'file:new-mindmap', name: 'New mind map', category: 'File', run: () => void newDocument('mindmap') },
  { id: 'file:new-folder', name: 'New folder', category: 'File', run: () => prompt('New folder', 'Folder name', 'New folder', (n) => void newDocument('folder', null, undefined, n)) },
  { id: 'file:delete', name: 'Delete this document…', category: 'File', when: () => !!docId() && canEdit(), run: () => { const d = project()?.documents.find((x) => x.id === docId()); if (d) deleteDocument(d); } },
];
