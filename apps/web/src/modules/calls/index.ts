import { createElement } from 'react';
import { Video } from 'lucide-react';
import type { WebModule } from '../../core/modules/api.js';
import { chunkLoader } from '../../kernel/ui/retryChunk.js';

export const module: WebModule = {
  id: 'calls',
  register(api) {
    api.modules.add({ id: 'calls', label: 'Call' });
    api.panels.add({
      id: 'calls.panel', alias: 'video', label: 'Call', scope: 'project', order: 90,
      icon: createElement(Video, { size: 16 }), version: 1,
      parse(raw: unknown) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid panel payload');
        return {};
      },
      load: () => import('./VideoPanel.js'),
    });
    api.commands.add({
      id: 'calls.open-call', alias: 'view:video', name: 'Start / join video call', category: 'View',
      load: chunkLoader(() => import('./commands.js'), m => m.commands[0]),
    });
  },
};
export const loadCallSettings = () => import('./CallSettings.js');

declare module '../../core/modules/api.js' {
  interface LegacyModals { video: { kind: 'video' } }
}
