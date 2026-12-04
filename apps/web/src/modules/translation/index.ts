import { registerCommandGroup } from '../../core/modules/commandGroup.js';
import { createElement } from 'react';
import { chunkLoader } from '../../kernel/ui/retryChunk.js';
import type { WebModule } from '../../core/modules/api.js';

export const module: WebModule = {
  id: 'translation',
  register(api) {
    registerCommandGroup(api, [
      { id: 'translation.file-translate', opensModal: true, alias: 'file:translate', name: 'AutoTranslate script…', category: 'File', legacyOrder: 27 },
    ], () => import('./commandActions.js'));
    api.modules.add({ id: 'translation', label: 'Translation' });
    api.modals.add({
      id: 'translation.translate', alias: 'translate', version: 1,
      parse(raw: unknown) {
        const docId = (raw as { docId?: unknown } | null)?.docId;
        if (typeof docId !== 'string') throw new Error('Invalid document ID');
        return { docId };
      },
      load: chunkLoader(
        () => import('./TranslateModal.js'),
        ({ TranslateModal }) => ({ default: ({ value, onClose }) => createElement(TranslateModal, { ...value, onClose }) }),
      ),
    });
  },
};

declare module '../../core/modules/api.js' {
  interface LegacyModals { translate: { kind: 'translate'; docId: string } }
}
