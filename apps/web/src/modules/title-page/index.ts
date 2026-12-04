import { registerCommandGroup } from '../../core/modules/commandGroup.js';
import type { WebModule } from '../../core/modules/api.js';

export const module: WebModule = {
  id: 'title-page',
  register(api) {
    registerCommandGroup(api, [
      { id: 'title-page.file-titlepage', opensModal: true, alias: 'file:titlepage', name: 'Edit title page', category: 'File', legacyOrder: 23 },
    ], () => import('./commandActions.js'));
    api.modules.add({ id: 'title-page', label: 'Title page' });
    api.actions.add({ id: 'title-page.workspace-button', slot: 'workspace.document-actions', load: () => import('./WorkspaceAction.js') });
    api.modals.add({
      id: 'title-page.edit', alias: 'titlepage', version: 1,
      parse(raw: unknown) {
        const value = raw as { docId?: unknown } | null;
        if (typeof value?.docId !== 'string') throw new Error('Invalid document ID');
        return { docId: value.docId };
      },
      load: () => import('./TitlePageModal.js'),
    });
  },
};
