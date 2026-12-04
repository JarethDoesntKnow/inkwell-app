import type { WebModule } from '../../core/modules/api.js';

export const module: WebModule = {
  id: 'notifications',
  register(api) {
    api.shellSlots.add({ id: 'notifications.ribbon', slot: 'ribbon', load: () => import('./NotificationRibbon.js') });
  },
};
