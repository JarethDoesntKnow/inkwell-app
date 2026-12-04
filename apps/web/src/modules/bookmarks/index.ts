import { createElement } from 'react';
import { Bookmark } from 'lucide-react';
import type { WebModule } from '../../core/modules/api.js';
import { chunkLoader } from '../../kernel/ui/retryChunk.js';

const loadCommands = () => import('./commands.js');

export const module: WebModule = {
  id: 'bookmarks',
  register(api) {
    api.modules.add({ id: 'bookmarks', label: 'Bookmarks' });
    api.panels.add({
      id: 'bookmarks.panel', alias: 'bookmarks', label: 'Bookmarks', scope: 'document', order: 60,
      icon: createElement(Bookmark, { size: 16 }), version: 1,
      parse(raw: unknown) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid panel payload');
        return {};
      },
      load: () => import('./BookmarksPanel.js'),
    });
    api.commands.add({
      id: 'bookmarks.open-bookmarks', alias: 'view:bookmarks', name: 'Show bookmarks', category: 'View',
      load: chunkLoader(loadCommands, m => ({ run: m.openBookmarks })),
    });
    api.commands.add({
      id: 'bookmarks.toggle-bookmark', alias: 'edit:bookmark', name: 'Toggle bookmark (pin) on line', category: 'Edit',
      hotkey: 'Mod-Alt-b', load: chunkLoader(loadCommands, m => ({ run: m.toggleBookmark })),
    });
  },
};
