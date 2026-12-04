import { productionLimits } from '@inkwell/shared/kernel';
import * as Y from 'yjs';
import { isId, parseKey, productionText } from '@inkwell/shared/modules/shot-list';
import type { StoryboardLayout } from '@inkwell/shared/modules/storyboard';
import { chunkLoader } from '../../kernel/ui/retryChunk.js';
import type { WebModule } from '../../core/modules/api.js';
import { hasAction, names, runAction, type Action } from './actions.js';
import type { StoryboardViewPayload } from './View.js';

declare module '../../core/modules/api.js' {
  interface ViewPayloads { 'storyboard.view': StoryboardViewPayload }
  interface PanelPayloads { 'storyboard.panel': null }
}

const loadCommands = () => import('./commands.js');
const modalActions = new Set<Action>(['move', 'pdf', 'share']);

export const module: WebModule = {
  id: 'storyboard',
  requires: ['shot-list', 'share'],
  register(api) {
    api.modules.add({ id: 'storyboard', label: 'Storyboard' });

    api.views.add({
      id: 'storyboard.view',
      version: 1,
      label: 'Storyboard',
      icon: 'list',
      scope: 'document',
      defaultPayload: tab => ({ docId: tab.docId ?? '' }),
      parse(raw) {
        const value = raw as Partial<StoryboardViewPayload> | null;
        if (
          !isId(value?.docId) ||
          (value.shotId !== undefined && !isId(value.shotId)) ||
          (value.frameId !== undefined && !isId(value.frameId))
        ) {
          throw new Error('Invalid Storyboard view');
        }
        const filters = value.filters;
        const layout: StoryboardLayout | undefined =
          value.layout === 2 || value.layout === 4 || value.layout === 6 ? value.layout : undefined;
        return {
          docId: value.docId,
          shotId: value.shotId,
          frameId: value.frameId,
          layout,
          followSelection: value.followSelection === true,
          filters: filters && {
            query: typeof filters.query === 'string' ? filters.query : '',
            scene: typeof filters.scene === 'string' ? filters.scene : '',
            needsReview: filters.needsReview === true,
            missingImage: filters.missingImage === true,
          },
        };
      },
      title: () => 'Storyboard',
      load: () => import('./View.js'),
      loadHistory: () => import('./history.js'),
    });

    api.commands.add({
      id: 'storyboard.open',
      name: 'Open storyboard',
      category: 'Storyboard',
      when: ctx => !!ctx.docId,
      load: chunkLoader(loadCommands, ({ openCurrentStoryboard }) => ({ run: openCurrentStoryboard })),
    });

    for (const [action, name] of Object.entries(names) as [Action, string][]) {
      api.commands.add({
        id: 'storyboard.' + action,
        name,
        category: 'Storyboard',
        opensModal: modalActions.has(action),
        when: () => hasAction(action),
        load: async () => ({ run: () => runAction(action) }),
      });
    }

    api.panels.add({
      id: 'storyboard.panel',
      alias: 'storyboard-panel',
      label: 'Storyboard',
      scope: 'document',
      version: 1,
      parse: () => null,
      load: () => import('./Panel.js'),
    });

    api.actions.add({
      id: 'storyboard.editor-overlay',
      slot: 'shot-list.overlay-actions',
      load: () => import('./ShotAction.js'),
    });

    api.actions.add({
      id: 'storyboard.shot-inspector',
      slot: 'shot-list.inspector-actions',
      load: () => import('./ShotAction.js'),
    });

    api.actions.add({
      id: 'storyboard.shot-entity-action',
      slot: 'shot-list.entity-actions',
      load: () => import('./ShotAction.js'),
    });

    api.actions.add({
      id: 'storyboard.shot-entity-frames',
      slot: 'shot-list.entity-sections',
      load: chunkLoader(() => import('./ShotAction.js'), ({ ShotEntityFrames }) => ({ default: ShotEntityFrames })),
    });

    api.graphKinds.add({
      id: 'storyboard.frame',
      alias: 'storyboard-frame',
      label: 'Frames',
      singular: 'Frame',
      color: 'var(--accent)',
      show: false,
      linkOrder: 55,
    });
    api.edgeKinds.add({ id: 'storyboard.frame-shot-edge', alias: 'storyboard-frame-shot' });
    api.graphContributors.add({ id: 'storyboard.graph', load: () => import('./graph.js') });

    api.entities.add({
      id: 'storyboard.entity',
      nodeKind: 'storyboard-frame',
      title(ref, project) {
        const parts = parseKey(ref.slice('storyboard-frame:'.length), 2);
        if (parts && project) {
          const text = productionText(project, 'frameCaption', parts[0], parts[1]);
          if (text instanceof Y.Text && text.length <= productionLimits.hardStoredNote) {
            const snippet = text.toString().trim().replace(/\s+/g, ' ').slice(0, 48);
            if (snippet) return snippet;
          }
        }
        return 'Storyboard frame';
      },
      open(node, _from, navigation) {
        navigation.openPage(node.id);
        return true;
      },
      load: () => import('./Entity.js'),
    });

    api.shareRenderers.add({
      id: 'storyboard',
      parseData(raw) { return raw; },
      load: chunkLoader(
        () => import('./Shared.js'),
        ({ default: Shared, parseData }) => ({ default: ({ data }: { data: unknown }) => Shared({ data: parseData(data) }) }),
      ),
    });
  },
};
