import { registerCommandGroup } from '../../core/modules/commandGroup.js';
import { legacyView } from '../../core/modules/legacyView.js';
import { chunkLoader } from '../../kernel/ui/retryChunk.js';
import type { WebModule } from '../../core/modules/api.js';

export const module: WebModule = {
  id: 'graph',
  register(api) {
    api.graphContributors.add({
      id: 'graph.screenplay', order: -100,
      load: chunkLoader(
        () => import('./screenplay.js'),
        ({ buildScreenplayGraph }) => ({ build: ctx => buildScreenplayGraph(ctx.documents, ctx.characters, ctx.locations) }),
      ),
    });

    registerCommandGroup(api, [
      { id: 'graph.view-graph', alias: 'view:graph', name: 'Open graph view', category: 'View', legacyOrder: 35, hotkey: 'Mod-g' },
    ], () => import('./commandActions.js'));
    api.views.add(legacyView('graph.view', 'graph', 'Graph view', 'waypoints', 'project',
      chunkLoader(() => import('./Graph.js'), ({ GraphView }) => ({ default: GraphView }))));
  },
};

declare module '../../core/modules/api.js' {
  interface LegacyTabKinds { graph: true }
}
