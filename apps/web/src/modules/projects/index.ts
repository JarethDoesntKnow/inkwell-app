import { registerCommandGroup } from '../../core/modules/commandGroup.js';
import { createElement } from 'react';
import { Files } from 'lucide-react';
import { legacyView } from '../../core/modules/legacyView.js';
import { chunkLoader } from '../../kernel/ui/retryChunk.js';
import type { WebModule } from '../../core/modules/api.js';

export const module: WebModule = {
  id: 'projects',
  register(api) {
    registerCommandGroup(api, [
      { id: 'projects.app-home', alias: 'app:home', name: 'Go to all projects', category: 'App', legacyOrder: 8 },
      { id: 'projects.app-new-project', opensModal: true, alias: 'app:new-project', name: 'New project…', category: 'App', legacyOrder: 9 },
      { id: 'projects.app-delete-project', opensModal: true, alias: 'app:delete-project', name: 'Delete this project…', category: 'App', legacyOrder: 10, when: ctx => ctx.projectRole === 'owner' },
      { id: 'projects.file-new-script', alias: 'file:new-script', name: 'New script', category: 'File', legacyOrder: 17, hotkey: 'Mod-Alt-n', global: true },
      { id: 'projects.file-new-note', alias: 'file:new-note', name: 'New note', category: 'File', legacyOrder: 18, hotkey: 'Mod-Shift-Alt-n' },
      { id: 'projects.file-new-mindmap', alias: 'file:new-mindmap', name: 'New mind map', category: 'File', legacyOrder: 19 },
      { id: 'projects.file-new-folder', opensModal: true, alias: 'file:new-folder', name: 'New folder', category: 'File', legacyOrder: 20 },
      { id: 'projects.file-delete', opensModal: true, alias: 'file:delete', name: 'Delete this document…', category: 'File', legacyOrder: 24, when: ctx => !!ctx.docId && ctx.canEdit },
    ], () => import('./commandActions.js'));
    api.modals.add({
      id: 'projects.create', alias: 'newproject', version: 1, useShellBoundary: true,
      parse() {},
      load: chunkLoader(() => import('./NewProjectModal.js'), ({ NewProjectModal }) => ({ default: NewProjectModal })),
    });
    api.panels.add({
      id: 'projects.files', alias: 'files', label: 'Files', side: 'left', scope: 'application',
      order: 0, icon: createElement(Files, { size: 16 }), version: 1, parse() {}, useSidebarBoundary: true,
      load: chunkLoader(() => import('./FilesPane.js'), ({ FilesPane }) => ({ default: FilesPane })),
    });
    api.views.add(legacyView('projects.home', 'welcome', 'Home', 'home', 'application',
      chunkLoader(() => import('./Welcome.js'), ({ Welcome }) => ({ default: Welcome }))));
  },
};

declare module '../../core/modules/api.js' {
  interface LegacyTabKinds { welcome: true }
  interface LeftPanelKinds { files: true }
  interface LegacyModals { newproject: { kind: 'newproject' } }
}
