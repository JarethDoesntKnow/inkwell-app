import type { WebModule } from '../../core/modules/api.js';

export const module: WebModule = {
  id: 'shot-list',
  register(api) {
    api.modules.add({ id: 'shot-list', label: 'Shot List' });
    api.views.add({
      id: 'shot-list.view',
      version: 1,
      label: 'Shot List',
      icon: 'list',
      scope: 'project',
      parse: () => null,
      title: () => 'Shot List',
      load: async () => ({ default: () => 'Shot List' }),
    });
    api.commands.add({
      id: 'shot-list.count',
      name: 'Count shots',
      category: 'Shot List',
      load: async () => ({ run: () => 1 }),
    });
    api.shareRenderers.add({
      id: 'shot-list',
      parseData(raw) {
        if (!Array.isArray(raw) || !raw.every(shot => typeof shot === 'string')) throw new Error('Invalid shot list');
        return raw as string[];
      },
      load: async () => ({ default: ({ data }: { data: string[] }) => data.join(', ') }),
    });
  },
};
