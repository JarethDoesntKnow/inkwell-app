import { registerCommandGroup } from '../../core/modules/commandGroup.js';
import { createElement } from 'react';
import { MapPin, Users } from 'lucide-react';
import { legacyView } from '../../core/modules/legacyView.js';
import { chunkLoader } from '../../kernel/ui/retryChunk.js';
import type { WebModule } from '../../core/modules/api.js';

const loadNamedDatabase = () => import('./NamedDatabase.js');

export const module: WebModule = {
  id: 'entities', requires: [],
  register(api) {
    api.databaseTabs.add({
      id: 'entities.characters-section', recordKind: 'character', label: 'Characters', order: 10,
      search: true, icon: createElement(Users, { size: 11 }),
      load: chunkLoader(loadNamedDatabase, ({ CharacterDatabase }) => ({ default: CharacterDatabase })),
    });
    api.databaseTabs.add({
      id: 'entities.locations-section', recordKind: 'location', label: 'Locations', order: 20,
      search: true, icon: createElement(MapPin, { size: 11 }),
      load: chunkLoader(loadNamedDatabase, ({ LocationDatabase }) => ({ default: LocationDatabase })),
    });
    registerCommandGroup(api, [
      { id: 'entities.view-characters', alias: 'view:characters', name: 'Open characters & locations database', category: 'View', legacyOrder: 34 },
    ], () => import('./commandActions.js'));
    api.shellSlots.add({ id: 'entities.catalog', slot: 'effects', load: () => import('./CatalogEffect.js') });
    api.panels.add({
      id: 'entities.characters', alias: 'characters', label: 'Characters & locations', side: 'left', scope: 'application',
      order: 20, icon: createElement(Users, { size: 16 }), version: 1, parse() {}, useSidebarBoundary: true,
      load: chunkLoader(() => import('./CharactersPane.js'), ({ CharactersPane }) => ({ default: CharactersPane })),
    });
    api.views.add(legacyView('entities.database', 'characters', 'Characters & locations', 'users', 'project',
      chunkLoader(() => import('./Database.js'), ({ DatabaseView }) => ({ default: DatabaseView }))));
    api.graphContributors.add({ id: 'entities.records', load: () => import('./graphRecords.js') });
    api.panels.add({ id: 'entities.links', alias: 'links', version: 1, parse(raw: unknown) { if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid links payload'); return {}; }, label: 'Links', scope: 'project', load: () => import('./PanelEntry.js') });
    api.views.add({ id: 'entities.page', aliases: ['entity'], version: 1,
      label: 'Element', icon: 'box', scope: 'project',
      defaultPayload: tab => ({ ref: tab.ref ?? '' }),
      parse(raw: unknown) { const p = raw as { ref?: unknown }; if (!p || typeof p.ref !== 'string') throw new Error('Invalid view payload'); return { ref: p.ref }; },
      title: ({ payload, projectDoc }) => api.resolveEntity(payload.ref)?.title?.(payload.ref, projectDoc)
        ?? (payload.ref.slice(payload.ref.indexOf(':') + 1) || 'Element'),
      load: () => import('./ViewEntry.js'),
      history(ctx) {
        const entity = api.resolveEntity(ctx.payload.ref);
        if (entity?.history) return entity.history(ctx);
        return entity?.loadHistory?.().then(provider => provider.target(ctx)) ?? null;
      },
    });
    api.modules.add({ id: 'entities', label: 'Entities' });
    api.commands.add({ id: 'entities.links', alias: 'view:links', name: 'Show links and backlinks', category: 'View', load: chunkLoader(() => import('./commands.js'), m => m.commands.find(c => c.id === 'view:links')!) });
  },
};

declare module '../../core/modules/api.js' {
  interface LegacyTabKinds { characters: true }
  interface LeftPanelKinds { characters: true }
}
