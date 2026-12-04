import { createElement } from 'react';
import { legacyView } from '../../core/modules/legacyView.js';
import { chunkLoader } from '../../kernel/ui/retryChunk.js';
import type { WebModule } from '../../core/modules/api.js';

export const module: WebModule = {
  id: 'notes',
  register(api) {
    api.documentExports.add({
      id: 'notes.export', kind: 'notes', title: 'Export note', fallbackName: 'note',
      formats: [
        { id: 'md', label: 'Markdown', ext: 'md', mime: 'text/markdown' },
        { id: 'html', label: 'HTML', ext: 'html', mime: 'text/html' },
        { id: 'txt', label: 'Plain text', ext: 'txt', mime: 'text/plain' },
      ],
      async serialize(doc, format, name) {
        const { serializeNotes } = await import('./serialize.js');
        return serializeNotes(doc, format, name);
      },
    });
    api.views.add(legacyView('notes.editor', 'notes', 'Notes', 'sticky-note', 'document',
      chunkLoader(() => import('./Notes.js'), ({ NotesView }) => ({ default: ({ docId }) => createElement(NotesView, { docId: docId! }) }))));
    api.graphContributors.add({ id: 'notes.links', load: () => import('./graphLinks.js') });
  },
};

declare module '../../core/modules/api.js' {
  interface LegacyTabKinds { notes: true }
}
