import { registerFlatPreferences } from '../../core/modules/flatPreferences.js';
import { registerCommandGroup } from '../../core/modules/commandGroup.js';
import type { WebModule } from '../../core/modules/api.js';

export const module: WebModule = {
  id: 'pagination',
  register(api) {
    registerFlatPreferences(api, 'pagination', { pageView: true });
    registerCommandGroup(api, [
      { id: 'pagination.view-page-view', alias: 'view:page-view', name: 'Toggle page view (page breaks)', category: 'View', legacyOrder: 44 },
    ], () => import('./commandActions.js'));
    api.status.add({
      id: 'pagination.status', label: 'Page and scene', scope: 'document', placement: 'main', order: 20, quiet: true,
      load: () => import('./PaginationStatus.js'),
    });
  },
};

declare module '../../core/modules/api.js' {
  interface FlatPreferences {
    pageView: boolean;
  }
}
