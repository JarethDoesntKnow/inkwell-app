import { isId, parseKey, readRegisters } from '@inkwell/shared/modules/shot-list';
import { hasAction, names, runAction, type Action } from './actions.js';
import { chunkLoader } from '../../kernel/ui/retryChunk.js';
import type { WebModule } from '../../core/modules/api.js';
import type { AnchorPayload } from './AnchorModal.js';
import type { ShotViewPayload } from './View.js';

declare module '../../core/modules/api.js' {
  interface ViewPayloads { 'shot-list.view': ShotViewPayload }
  interface PanelPayloads { 'shot-list.panel': null }
  interface ModalPayloads { 'shot-list.anchor': AnchorPayload }
}

const loadSelection = () => import('./selection.js');

export const module: WebModule = {
  id: 'shot-list', requires: ['breakdown', 'share'],
  register(api) {
    api.modules.add({ id: 'shot-list', label: 'Shot List' });
    api.views.add({
      id: 'shot-list.view', version: 1, label: 'Shot list', icon: 'list', scope: 'document',
      defaultPayload: tab => ({ docId: tab.docId ?? '' }),
      parse(raw) {
        const value = raw as Partial<ShotViewPayload> | null;
        if (!isId(value?.docId) || (value.shotId !== undefined && !isId(value.shotId))) throw new Error('Invalid Shot list view');
        const filters = value.filters;
        return { docId: value.docId, shotId: value.shotId, filters: filters && {
          query: typeof filters.query === 'string' ? filters.query : '',
          scene: typeof filters.scene === 'string' ? filters.scene : '',
          size: typeof filters.size === 'string' ? filters.size : '',
          gear: typeof filters.gear === 'string' ? filters.gear : '',
          needsReview: filters.needsReview === true,
        } };
      },
      title: () => 'Shot list', load: () => import('./View.js'), loadHistory: () => import('./history.js'),
    });
    api.commands.add({
      id: 'shot-list.open', name: 'Open shot list', category: 'Shot List', when: ctx => !!ctx.docId,
      load: chunkLoader(loadSelection, ({ openCurrentList }) => ({ run: openCurrentList })),
    });
    api.commands.add({
      id: 'shot-list.create', opensModal: true, name: 'Create shot from selection', category: 'Shot List', when: ctx => !!ctx.docId && ctx.canEdit,
      load: chunkLoader(loadSelection, ({ createFromSelection }) => ({ run: createFromSelection })),
    });
    for (const [action, name] of Object.entries(names) as [Action, string][]) api.commands.add({
      id: 'shot-list.' + action, name, category: 'Shot List', when: () => hasAction(action),
      load: async () => ({ run: () => runAction(action) }),
    });
    api.panels.add({
      id: 'shot-list.panel', alias: 'shots-panel', label: 'Shots', scope: 'document', version: 1,
      parse: () => null, load: () => import('./Panel.js'),
    });
    api.editorOverlays.add({ id: 'shot-list.source', load: () => import('./Overlay.js') });
    api.modals.add({
      id: 'shot-list.anchor', alias: 'shot-list-anchor', version: 1,
      parse(raw) {
        const value = raw as Partial<AnchorPayload> | null;
        if (!isId(value?.docId) || !isId(value.sceneId) || !Array.isArray(value.lineIds) || (!value.lineIds.length && !value.shotId) ||
            value.lineIds.length > 100 || !value.lineIds.every(isId) || (value.shotId !== undefined && !isId(value.shotId))) {
          throw new Error('Invalid shot selection');
        }
        return { docId: value.docId, sceneId: value.sceneId, lineIds: value.lineIds, shotId: value.shotId,
          preview: typeof value.preview === 'string' ? value.preview.slice(0, 20_000) : undefined };
      },
      load: () => import('./AnchorModal.js'),
    });
    api.graphKinds.add({ id: 'shot-list.shot', alias: 'shot', label: 'Shots', singular: 'Shot', color: 'var(--accent)', show: true, linkOrder: 50 });
    api.edgeKinds.add({ id: 'shot-list.source-edge', alias: 'shot-source' });
    api.graphContributors.add({ id: 'shot-list.graph', load: () => import('./graph.js') });
    api.entities.add({
      id: 'shot-list.entity', nodeKind: 'shot',
      title(ref, project) {
        const parts = parseKey(ref.slice('shot:'.length), 2);
        if (parts && project) {
          const title = readRegisters(project, parts[0], ['shotFields']).data.get('shotFields')?.get(parts[1])?.get('title');
          if (typeof title === 'string' && title.trim()) return title.trim();
        }
        return 'Shot';
      },
      open(node, _from, navigation) { navigation.openPage(node.id); return true; },
      load: () => import('./Entity.js'),
    });
    api.shareRenderers.add({
      id: 'shot-list',
      parseData(raw) { return raw; },
      load: chunkLoader(
        () => import('./Shared.js'),
        ({ default: Shared, parseData }) => ({ default: ({ data }: { data: unknown }) => Shared({ data: parseData(data) }) }),
      ),
    });
  },
};
