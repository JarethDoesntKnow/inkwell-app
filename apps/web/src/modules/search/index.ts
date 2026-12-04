import { registerCommandGroup } from '../../core/modules/commandGroup.js';
import { createElement } from 'react';
import { Search } from 'lucide-react';
import { chunkLoader } from '../../kernel/ui/retryChunk.js';
import type { WebModule } from '../../core/modules/api.js';

export const module: WebModule = {
  id: 'search',
  register(api) {
    registerCommandGroup(api, [
      { id: 'search.view-search', alias: 'view:search', name: 'Search in project', category: 'View', legacyOrder: 43, hotkey: 'Mod-Shift-f', global: true },
    ], () => import('./commandActions.js'));
    api.panels.add({
      id: 'search.search', alias: 'search', label: 'Search', side: 'left', scope: 'application',
      order: 10, icon: createElement(Search, { size: 16 }), version: 1, parse() {}, useSidebarBoundary: true,
      load: chunkLoader(() => import('./SearchPane.js'), ({ SearchPane }) => ({ default: SearchPane })),
    });
  },
};

declare module '../../core/modules/api.js' {
  interface LeftPanelKinds { search: true }
}
