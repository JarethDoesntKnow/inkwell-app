import { registerCommandGroup } from '../../core/modules/commandGroup.js';
import { createElement } from 'react';
import { chunkLoader } from '../../kernel/ui/retryChunk.js';
import type { WebModule } from '../../core/modules/api.js';
import type { PdfPreviewSettings } from '../../lib/store.js';

export const module: WebModule = {
  id: 'transfer',
  register(api) {
    registerCommandGroup(api, [
      { id: 'transfer.file-import', alias: 'file:import', name: 'Import a file (Fountain, FDX, PDF, DOCX…)', category: 'File', legacyOrder: 21 },
      { id: 'transfer.file-export', opensModal: true, alias: 'file:export', name: 'Export / print…', category: 'File', legacyOrder: 22, hotkey: 'Mod-Alt-e' },
    ], () => import('./commandActions.js'));
    api.modules.add({ id: 'transfer', label: 'Import and export' });
    api.modals.add({
      id: 'transfer.export', alias: 'export', version: 1,
      parse(raw: unknown) {
        const value = raw as { docId?: unknown; pdfSettings?: PdfPreviewSettings } | null;
        if (typeof value?.docId !== 'string') throw new Error('Invalid document ID');
        return { docId: value.docId, pdfSettings: value.pdfSettings };
      },
      load: chunkLoader(
        () => import('./Export.js'),
        ({ ExportModal }) => ({ default: ({ value, onClose }) => createElement(ExportModal, { ...value, onClose }) }),
      ),
    });
  },
};

declare module '../../core/modules/api.js' {
  interface LegacyModals { export: { kind: 'export'; docId: string; pdfSettings?: import('../../lib/store.js').PdfPreviewSettings } }
}
