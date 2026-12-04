import { registerFlatPreferences } from '../../core/modules/flatPreferences.js';
import { registerCommandGroup } from '../../core/modules/commandGroup.js';
import type { WebModule } from '../../core/modules/api.js';

export const module: WebModule = {
  id: 'spellcheck',
  register(api) {
    registerFlatPreferences(api, 'spellcheck', { spellcheck: 'inkwell', dictionary: [] });
    registerCommandGroup(api, [
      { id: 'spellcheck.tool-spell', alias: 'tool:spell', name: 'Toggle spellcheck', category: 'Tools', legacyOrder: 85 },
    ], () => import('./commandActions.js'));
    api.modules.add({ id: 'spellcheck', label: 'Spellcheck' });
  },
};

export { addWord, initSpell, respell, spellKey, spellPlugin, suggest } from './spell.js';
export const loadSpellSettings = () => import('./SpellSettings.js');

declare module '../../core/modules/api.js' {
  interface FlatPreferences {
    spellcheck: 'inkwell' | 'browser' | 'off';
    dictionary: string[];
  }
}
