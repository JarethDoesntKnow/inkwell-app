import type { ModuleDefinition } from '../../extensions/index.js';
import type { SharedModules } from '../../extensions/sharedModules.js';
export const module: ModuleDefinition<SharedModules> = {
  id: 'share', requires: [],
  register(api) { api.add('share', { id: 'share', label: 'Share' }); },
};
