import { createElement } from 'react';
import { legacyView } from '../../core/modules/legacyView.js';
import { chunkLoader } from '../../kernel/ui/retryChunk.js';
import type { WebModule } from '../../core/modules/api.js';

export const module: WebModule = {
  id: 'mindmaps',
  register(api) {
    api.documentExports.add({
      id: 'mindmaps.export', kind: 'mindmap', title: 'Export mind map', fallbackName: 'mind map',
      formats: [
        { id: 'md', label: 'Markdown outline', ext: 'md', mime: 'text/markdown' },
        { id: 'txt', label: 'Plain text outline', ext: 'txt', mime: 'text/plain' },
        { id: 'json', label: 'JSON', ext: 'json', mime: 'application/json' },
      ],
      async serialize(doc, format) {
        const mind = doc.getMap('mind').toJSON();
        if (format === 'json') return JSON.stringify(mind, null, 2);
        const { mindOutline } = await import('./mindOutline.js');
        return mindOutline(mind, format === 'md' ? '- ' : '');
      },
    });
    api.views.add(legacyView('mindmaps.editor', 'mindmap', 'Mind map', 'network', 'document',
      chunkLoader(() => import('./MindMap.js'), ({ MindMapView }) => ({ default: ({ docId }) => createElement(MindMapView, { docId: docId! }) }))));
    api.modules.add({ id: 'mindmaps', label: 'Mind maps' });
  },
};

export { mindOutline } from './mindOutline.js';

declare module '../../core/modules/api.js' {
  interface LegacyTabKinds { mindmap: true }
}
