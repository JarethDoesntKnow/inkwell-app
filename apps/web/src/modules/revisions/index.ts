import { registerFlatPreferences } from '../../core/modules/flatPreferences.js';
import { createElement } from 'react';
import { GitBranch } from 'lucide-react';
import { chunkLoader } from '../../kernel/ui/retryChunk.js';
import type { WebModule } from '../../core/modules/api.js';

const loadActions = () => import('./commandActions.js');

export const module: WebModule = {
  id: 'revisions',
  register(api) {
    registerFlatPreferences(api, 'revisions', { showDeleted: true });
    for (const spec of [
      { id: 'revisions.revisions', alias: 'view:revisions', name: 'Show revisions', category: 'View', legacyOrder: 40 },
      { id: 'revisions.start', alias: 'rev:start', name: 'Start next revision color', category: 'Production', legacyOrder: 73 },
      { id: 'revisions.pause', alias: 'rev:pause', name: 'Pause revision tracking', category: 'Production', legacyOrder: 74 },
      { id: 'revisions.resume', alias: 'rev:resume', name: 'Resume revision tracking', category: 'Production', legacyOrder: 75 },
      { id: 'revisions.accept', opensModal: true, alias: 'rev:accept', name: 'Accept all revisions', category: 'Production', legacyOrder: 76 },
      { id: 'revisions.reject', opensModal: true, alias: 'rev:reject', name: 'Reject all revisions', category: 'Production', legacyOrder: 77 },
      { id: 'revisions.show-deleted', alias: 'rev:show-deleted', name: 'Toggle show deleted text', category: 'Production', legacyOrder: 78 },
    ]) {
      api.commands.add({
        ...spec,
        load: chunkLoader(loadActions, ({ commands }) => commands.find(command => command.id === spec.alias)!),
      });
    }
    api.status.add({
      id: 'revisions.status', label: 'Revision tracking', scope: 'document', placement: 'main', order: 30, quiet: true,
      load: () => import('./RevisionStatus.js'),
    });
    api.panels.add({
      id: 'revisions.revisions', alias: 'revisions', label: 'Revisions', scope: 'document',
      order: 20, icon: createElement(GitBranch, { size: 16 }), version: 1, parse() {}, useSidebarBoundary: true,
      load: chunkLoader(() => import('./Production.js'), ({ RevisionsPanel }) => ({ default: ({ docId }) => createElement(RevisionsPanel, { docId: docId! }) })),
    });
  },
};

declare module '../../core/modules/api.js' {
  interface LegacyRightPanelKinds { revisions: true }
}

declare module '../../core/modules/api.js' {
  interface FlatPreferences {
    showDeleted: boolean;
  }
}
