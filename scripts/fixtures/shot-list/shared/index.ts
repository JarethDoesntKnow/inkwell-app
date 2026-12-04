import type { ModuleDefinition } from '../../extensions/contracts.js';
import type { SharedModules } from '../../extensions/sharedModules.js';

export const module: ModuleDefinition<SharedModules> = {
  id: 'shot-list',
  register(api) {
    api.add('shot-list', { id: 'shot-list', label: 'Shot List' });
    api.portable.add('shot-list', {
      id: 'shot-list.entries',
      version: 1,
      metaKey: 'shotList',
      xmlKey: 'InkwellShotList',
      collect: ({ project, docId }) => project.getMap<string[]>('shot-list').get(docId),
      parse(raw) {
        if (!Array.isArray(raw) || !raw.every(shot => typeof shot === 'string')) throw new Error('Invalid shot list');
        return raw;
      },
      restore: ({ project, docId }, value) => {
        project.getMap('shot-list').set(docId, value);
      },
    });
  },
};
