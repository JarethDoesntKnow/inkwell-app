import { registerCommandGroup } from '../../core/modules/commandGroup.js';
import { createElement } from 'react';
import { Tag } from 'lucide-react';
import { chunkLoader } from '../../kernel/ui/retryChunk.js';
import type { WebModule } from '../../core/modules/api.js';

export const module: WebModule = {
  id: 'tagging-filters',
  register(api) {
    registerCommandGroup(api, [
      { id: 'tagging-filters.tool-tag-everywhere', opensModal: true, alias: 'tool:tag-everywhere', name: 'Tag all occurrences of the selected text…', category: 'Tagger', legacyOrder: 33 },
      { id: 'tagging-filters.filter-characters', opensModal: true, alias: 'filter:characters', name: 'Filter: dialogue of selected characters…', category: 'Filter', legacyOrder: 87 },
      { id: 'tagging-filters.filter-character-scenes', opensModal: true, alias: 'filter:character-scenes', name: 'Filter: scenes with selected characters…', category: 'Filter', legacyOrder: 88 },
      { id: 'tagging-filters.filter-non-dialogue', alias: 'filter:non-dialogue', name: 'Filter: non-dialogue only', category: 'Filter', legacyOrder: 89 },
      { id: 'tagging-filters.filter-shots', alias: 'filter:shots', name: 'Filter: list of shots', category: 'Filter', legacyOrder: 90 },
      { id: 'tagging-filters.filter-hide-shots', alias: 'filter:hide-shots', name: 'Filter: hide shots', category: 'Filter', legacyOrder: 91 },
      { id: 'tagging-filters.filter-hide-notes', alias: 'filter:hide-notes', name: 'Filter: hide notes', category: 'Filter', legacyOrder: 92 },
      { id: 'tagging-filters.filter-types', opensModal: true, alias: 'filter:types', name: 'Filter: custom by line type…', category: 'Filter', legacyOrder: 93 },
      { id: 'tagging-filters.filter-clear', alias: 'filter:clear', name: 'Clear filter', category: 'Filter', legacyOrder: 94, hotkey: 'Mod-Alt-x' },
    ], () => import('./commandActions.js'));
    api.shellSlots.add({ id: 'tagging-filters.dialog', slot: 'modal', load: () => import('./FilterDialog.js') });
    api.status.add({
      id: 'tagging-filters.status', label: 'Filter', scope: 'document', placement: 'left', order: -10, quiet: true,
      load: () => import('./FilterStatus.js'),
    });
    api.panels.add({
      id: 'tagging-filters.tags', alias: 'tags', label: 'Tags', side: 'left', scope: 'application',
      order: 30, icon: createElement(Tag, { size: 16 }), version: 1, parse() {}, useSidebarBoundary: true,
      load: chunkLoader(() => import('./TagsSidebar.js'), ({ TagsSidebar }) => ({ default: TagsSidebar })),
    });
  },
};

declare module '../../core/modules/api.js' {
  interface LeftPanelKinds { tags: true }
}
