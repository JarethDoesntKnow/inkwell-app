import type { UIContext, WebModule } from '../../core/modules/api.js';
import { chunkLoader } from '../../kernel/ui/retryChunk.js';

const loadActions = () => import('./commandActions.js');

export const module: WebModule = {
  id: 'locking',
  register(api) {
    for (const spec of [
      { id: 'locking.lock-line', alias: 'edit:lock-line', name: 'Lock / unlock line', category: 'Edit', legacyOrder: 68, hotkey: 'Mod-Alt-l', when: (ctx: UIContext) => ctx.canEdit || !!ctx.isAdmin },
      { id: 'locking.lock-scene', alias: 'edit:lock-scene', name: 'Lock / unlock scene', category: 'Edit', legacyOrder: 69, when: (ctx: UIContext) => ctx.canEdit },
      { id: 'locking.omit-scene', alias: 'edit:omit-scene', name: 'Omit scene (leave OMITTED placeholder)', category: 'Production', legacyOrder: 70 },
      { id: 'locking.unomit-scene', alias: 'edit:unomit-scene', name: 'Restore omitted scene heading', category: 'Production', legacyOrder: 71 },
      { id: 'locking.lock-scenes', alias: 'rev:lock-scenes', name: 'Lock scene numbers', category: 'Production', legacyOrder: 79 },
      { id: 'locking.unlock-scenes', alias: 'rev:unlock-scenes', name: 'Unlock scene numbers (renumber)', category: 'Production', legacyOrder: 80 },
      { id: 'locking.lock-pages', alias: 'rev:lock-pages', name: 'Lock pages', category: 'Production', legacyOrder: 81 },
      { id: 'locking.unlock-pages', alias: 'rev:unlock-pages', name: 'Unlock pages', category: 'Production', legacyOrder: 82 },
      { id: 'locking.scene-numbers', alias: 'rev:scene-numbers', name: 'Show / hide scene numbers', category: 'Production', legacyOrder: 83 },
    ]) {
      api.commands.add({
        ...spec,
        load: chunkLoader(loadActions, ({ commands }) => commands.find(command => command.id === spec.alias)!),
      });
    }
    api.actions.add({
      id: 'locking.production-controls', slot: 'revisions.controls',
      load: () => import('./ProductionLocks.js'),
    });
  },
};
