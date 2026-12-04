import type { ServerModule } from '../../core/modules/api.js';

export const module: ServerModule = {
  id: 'shot-list',
  register(api) {
    api.modules.add({ id: 'shot-list', label: 'Shot List' });
    api.shares.add({
      id: 'shot-list',
      label: 'Shot List',
      needsDoc: false,
      resolve: () => ['Wide shot'],
    });
  },
};
