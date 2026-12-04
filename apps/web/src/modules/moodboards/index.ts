import { createElement } from 'react';
import { Images } from 'lucide-react';
import { plainObject, productionId } from '@inkwell/shared/kernel';
import { isMoodTarget, projectMoodBoards } from '@inkwell/shared/modules/moodboards';
import type { WebModule } from '../../core/modules/api.js';
import { chunkLoader } from '../../kernel/ui/retryChunk.js';
import { openMood, type MoodPayload } from './navigation.js';

declare module '../../core/modules/api.js' {
  interface ViewPayloads { 'moodboards.board': MoodPayload }
  interface PanelPayloads { 'moodboards.panel': null }
}

export const module: WebModule = {
  id: 'moodboards',
  register(api) {
    api.modules.add({ id: 'moodboards', label: 'Mood Boards' });
    api.views.add({
      id: 'moodboards.board', version: 1, label: 'Mood Boards', icon: 'image', scope: 'project', canSplit: true,
      parse(raw): MoodPayload {
        if (!plainObject(raw)) throw new Error('Invalid mood board selection.');
        const { boardId, cardId, historyDocId, action, target } = raw;
        if ((boardId !== undefined && !productionId(boardId)) || (cardId !== undefined && !productionId(cardId)) ||
          (historyDocId !== undefined && !productionId(historyDocId)) || (target !== undefined && !isMoodTarget(target)) ||
          (action !== undefined && action !== 'new' && action !== 'addImages' && action !== 'linkEntity')) {
          throw new Error('Invalid mood board selection.');
        }
        return { boardId, cardId, historyDocId, action, target };
      },
      defaultPayload: (): MoodPayload => ({}),
      title: ({ payload, projectDoc }) => payload.boardId && projectDoc
        ? projectMoodBoards(projectDoc).byBoard.get(payload.boardId)?.name || 'Mood Boards' : 'Mood Boards',
      load: () => import('./View.js'), loadHistory: () => import('./history.js'),
    });
    api.panels.add({ id: 'moodboards.panel', alias: 'moodboards-panel', version: 1, label: 'Mood Boards',
      scope: 'project', side: 'left', icon: createElement(Images, { size: 16 }),
      parse: () => null, load: () => import('./Panel.js') });
    for (const [action, name] of [
      ['open', 'Open Mood Boards'], ['new', 'New mood board'], ['addImages', 'Add mood board images'], ['linkEntity', 'Link mood board to an entity'],
    ] as const) api.commands.add({
      id: 'moodboards.' + action.toLowerCase(), alias: action === action.toLowerCase() ? undefined : 'moodboards.' + action,
      name, category: 'Mood Boards',
      when: ctx => !!ctx.projectId && (action === 'open' || ctx.canEdit),
      load: chunkLoader(() => import('./navigation.js'), mod => ({
        run: () => mod.openMood({ action: action === 'open' ? undefined : action }),
      })),
    });
    api.publicPages.add({ id: 'moodboards.public', path: '/mood-board/:token',
      parseParams: ({ token }) => ({ token }), load: () => import('./PublicPage.js') });
    for (const kind of ['scene', 'character', 'location']) {
      api.actions.add({ id: 'moodboards.' + kind + '-links', slot: 'entity.' + kind + '.actions',
        load: () => import('./EntityLinks.js') });
    }
    api.graphKinds.add({ id: 'moodboards.board-kind', alias: 'mood-board', label: 'Mood boards', singular: 'Mood board',
      color: '#9873aa', show: false, linkOrder: 12 });
    api.edgeKinds.add({ id: 'moodboards.link' });
    api.graphContributors.add({ id: 'moodboards.graph', order: 25, load: () => import('./graph.js') });
    api.entities.add({ id: 'moodboards.entity', nodeKind: 'mood-board',
      title: (ref, doc) => doc ? projectMoodBoards(doc).byBoard.get(ref.slice('mood-board:'.length))?.name || 'Mood board' : 'Mood board',
      open(node) { openMood({ boardId: node.recordId }); return true; } });
  },
};
