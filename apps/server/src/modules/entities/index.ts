import type { ServerModule } from '../../core/modules/api.js';
export const module: ServerModule = { id: 'entities', register(api) { api.modules.add({ id: 'entities', label: 'Entities' }); } };
