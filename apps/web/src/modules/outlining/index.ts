import { registerCommandGroup } from '../../core/modules/commandGroup.js';
import { ListTree } from 'lucide-react';
import { createElement } from 'react';
import { legacyView } from '../../core/modules/legacyView.js';
import { chunkLoader } from '../../kernel/ui/retryChunk.js';
import type { WebModule } from '../../core/modules/api.js';

const loadCards = () => import('./Cards.js');

export const module: WebModule = {
  id: 'outlining',
  register(api) {
    registerCommandGroup(api, [
      { id: 'outlining.view-cards', alias: 'view:cards', name: 'Open index cards', category: 'View', legacyOrder: 29, hotkey: 'Mod-Shift-k' },
      { id: 'outlining.view-cards-split', alias: 'view:cards-split', name: 'Open index cards beside script', category: 'View', legacyOrder: 30 },
      { id: 'outlining.view-canvas', alias: 'view:canvas', name: 'Open free-form card canvas', category: 'View', legacyOrder: 31 },
      { id: 'outlining.view-outline', alias: 'view:outline', name: 'Show outline', category: 'View', legacyOrder: 38 },
    ], () => import('./commandActions.js'));
    api.panels.add({
      id: 'outlining.outline', alias: 'outline', label: 'Outline', scope: 'document',
      order: 0, icon: createElement(ListTree, { size: 16 }), version: 1, parse() {}, useSidebarBoundary: true,
      load: chunkLoader(() => import('./Outline.js'), ({ OutlinePanel }) => ({ default: ({ docId }) => createElement(OutlinePanel, { docId: docId! }) })),
    });
    api.views.add(legacyView('outlining.cards', 'cards', 'Cards', 'layout-grid', 'document',
      chunkLoader(loadCards, ({ CardsView }) => ({ default: ({ docId }) => createElement(CardsView, { docId: docId! }) }))));
    api.views.add(legacyView('outlining.canvas', 'canvas', 'Canvas', 'presentation', 'document',
      chunkLoader(loadCards, ({ CanvasView }) => ({ default: ({ docId }) => createElement(CanvasView, { docId: docId! }) }))));
  },
};

declare module '../../core/modules/api.js' {
  interface LegacyTabKinds { cards: true; canvas: true }
  interface LegacyRightPanelKinds { outline: true }
}
