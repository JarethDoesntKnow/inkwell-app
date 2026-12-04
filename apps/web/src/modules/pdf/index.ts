import { registerCommandGroup } from '../../core/modules/commandGroup.js';
import type { Tab } from '../../lib/store.js';
import { createElement } from 'react';
import { legacyView } from '../../core/modules/legacyView.js';
import { chunkLoader } from '../../kernel/ui/retryChunk.js';
import type { WebModule } from '../../core/modules/api.js';

export const module: WebModule = {
  id: 'pdf',
  register(api) {
    registerCommandGroup(api, [
      { id: 'pdf.view-preview', alias: 'view:preview', name: 'Open print preview (exact PDF pages)', category: 'View', legacyOrder: 32, hotkey: 'Mod-Alt-p' },
    ], () => import('./commandActions.js'));
    api.views.add(legacyView('pdf.preview', 'preview', 'Print preview', 'printer', 'document',
      chunkLoader(() => import('./public.js'), ({ PreviewView }) => ({ default: ({ docId, activeTab }) => createElement(PreviewView, { docId: docId!, pdfSettings: (activeTab as Tab | null)?.pdfSettings }) }))));
  },
};

declare module '../../core/modules/api.js' {
  interface LegacyTabKinds { preview: true }
}
