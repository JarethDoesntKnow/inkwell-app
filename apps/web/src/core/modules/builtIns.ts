import { coreEdgeKinds, coreEntities, coreGraphKinds } from '../graph/registrations.js';
import type { WebModule } from './api.js';

export const builtIns: WebModule = {
  id: 'core',
  register(api) {
    coreGraphKinds.forEach(spec => api.graphKinds.add(spec));
    coreEdgeKinds.forEach(spec => api.edgeKinds.add(spec));
    coreEntities.forEach(spec => api.entities.add(spec));

  },
};
