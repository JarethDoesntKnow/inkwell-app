import { registerCommandGroup } from '../../core/modules/commandGroup.js';
import { registerAppearancePreferences } from './preferences.js';
import type { WebModule } from '../../core/modules/api.js';

export const module: WebModule = {
  id: 'appearance',
  register(api) {
    registerCommandGroup(api, [
      { id: 'appearance.app-theme', alias: 'app:theme', name: 'Toggle light/dark theme', category: 'App', legacyOrder: 7 },
    ], () => import('./commandActions.js'));
    api.modules.add({ id: 'appearance', label: 'Appearance' });
    registerAppearancePreferences(api);
  },
};

export { applyAppearance } from './applyAppearance.js';
export const loadAppearanceSettings = () => import('./Appearance.js');
