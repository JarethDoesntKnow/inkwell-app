import { registerCommandGroup } from '../../core/modules/commandGroup.js';
import { MessagesSquare, MessageSquare } from 'lucide-react';
import { createElement } from 'react';
import type { WebModule } from '../../core/modules/api.js';
import { chunkLoader } from '../../kernel/ui/retryChunk.js';

const loadPanels = () => import('./panels.js');

export const module: WebModule = {
  id: 'collaboration-messages',
  register(api) {
    registerCommandGroup(api, [
      { id: 'collaboration-messages.view-comments', alias: 'view:comments', name: 'Show comments', category: 'View', legacyOrder: 39, hotkey: 'Mod-Shift-m' },
      { id: 'collaboration-messages.view-chat', alias: 'view:chat', name: 'Show project chat', category: 'View', legacyOrder: 42 },
      { id: 'collaboration-messages.edit-comment', alias: 'edit:comment', name: 'Add comment', category: 'Edit', legacyOrder: 67, hotkey: 'Mod-Alt-m' },
    ], () => import('./commandActions.js'));
    api.panels.add({
      id: 'collaboration-messages.chat', alias: 'chat', label: 'Chat', scope: 'project',
      order: 50, icon: createElement(MessagesSquare, { size: 16 }), version: 1, parse() {}, useSidebarBoundary: true,
      load: chunkLoader(loadPanels, ({ ChatPanel }) => ({ default: ({ projectId }) => createElement(ChatPanel, { projectId: projectId! }) })),
    });
    api.panels.add({
      id: 'collaboration-messages.comments', alias: 'comments', label: 'Comments', scope: 'document',
      order: 10, icon: createElement(MessageSquare, { size: 16 }), version: 1, parse() {}, useSidebarBoundary: true,
      load: chunkLoader(loadPanels, ({ CommentsPanel }) => ({ default: ({ docId }) => createElement(CommentsPanel, { docId: docId! }) })),
    });
  },
};

declare module '../../core/modules/api.js' {
  interface LegacyRightPanelKinds { comments: true; chat: true }
}
