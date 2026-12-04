import type { ModuleDefinition } from '../../extensions/index.js';
import type { SharedModules } from '../../extensions/sharedModules.js';
export const module: ModuleDefinition<SharedModules> = {
  id: 'entities', requires: [],
  register(api) { api.add('entities', { id: 'entities', label: 'Entities' }); },
};
