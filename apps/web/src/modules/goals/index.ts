import { registerCommandGroup } from '../../core/modules/commandGroup.js';
import { flush } from './goals.js';
import type { WebModule } from '../../core/modules/api.js';

export const module: WebModule = {
  id: 'goals',
  register(api) {
    registerCommandGroup(api, [
      { id: 'goals.app-goals', opensModal: true, alias: 'app:goals', name: 'Writing goals and streaks', category: 'App', legacyOrder: 11 },
    ], () => import('./commandActions.js'));
    api.appEffects.add({ id: 'goals.flush', order: 10, start: () => ({ beforeUnload: flush, dispose() {} }) });
    api.shellSlots.add({ id: 'goals.session-words', slot: 'reports.sessionWords', load: () => import('./SessionWords.js') });
    api.modules.add({ id: 'goals', label: 'Writing goals' });
    api.modals.add({
      id: 'goals.progress', alias: 'goals', version: 1,
      parse(raw: unknown) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid goals payload');
        return {};
      },
      load: () => import('./GoalsModal.js'),
    });
  },
};
