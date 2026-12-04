import { registerCommandGroup } from '../../core/modules/commandGroup.js';
import type { WebModule } from '../../core/modules/api.js';
import { chunkLoader } from '../../kernel/ui/retryChunk.js';

export const module: WebModule = {
  id: 'admin',
  register(api) {
    registerCommandGroup(api, [
      { id: 'admin.app-admin', alias: 'app:admin', name: 'Open administration (users, groups, server)', category: 'App', legacyOrder: 13, when: ctx => !!ctx.isAdmin && !location.pathname.startsWith('/admin') },
      { id: 'admin.app-back-to-writing', alias: 'app:back-to-writing', name: 'Back to writing (leave administration)', category: 'App', legacyOrder: 14, when: ctx => location.pathname.startsWith('/admin') },
    ], () => import('./commandActions.js'));
    api.appPages.add({
      id: 'admin.page',
      match: path => path.startsWith('/admin') ? {} : null,
      load: chunkLoader(() => import('./Admin.js'), ({ AdminView }) => ({ default: AdminView })),
    });
  },
};
