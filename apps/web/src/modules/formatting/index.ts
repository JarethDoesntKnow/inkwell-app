import { registerFlatPreferences } from '../../core/modules/flatPreferences.js';
import { elementCommands } from './elementCommands.js';
import { registerCommandGroup } from '../../core/modules/commandGroup.js';
import { createElement } from 'react';
import { chunkLoader } from '../../kernel/ui/retryChunk.js';
import type { WebModule } from '../../core/modules/api.js';

export const module: WebModule = {
  id: 'formatting',
  register(api) {
    registerFlatPreferences(api, 'formatting', { showRuler: true });
    api.commandProviders.add(elementCommands);
    registerCommandGroup(api, [
      { id: 'formatting.file-format', opensModal: true, alias: 'file:format', name: 'Document format: template, margins, custom line types…', category: 'Format', legacyOrder: 28 },
      { id: 'formatting.view-ruler', alias: 'view:ruler', name: 'Toggle margin ruler', category: 'View', legacyOrder: 47 },
      { id: 'formatting.tool-language', opensModal: true, alias: 'tool:language', name: 'Set document language…', category: 'Format', legacyOrder: 86 },
    ], () => import('./commandActions.js'));
    api.modules.add({ id: 'formatting', label: 'Formatting' });
    api.modals.add({
      id: 'formatting.edit', alias: 'format', version: 1,
      parse(raw: unknown) {
        const docId = (raw as { docId?: unknown } | null)?.docId;
        if (typeof docId !== 'string') throw new Error('Invalid document ID');
        return { docId };
      },
      load: chunkLoader(
        () => import('./FormatEditor.js'),
        ({ FormatModal }) => ({ default: ({ value, onClose }) => createElement(FormatModal, { ...value, onClose }) }),
      ),
    });
  },
};

declare module '../../core/modules/api.js' {
  interface LegacyModals { format: { kind: 'format'; docId: string } }
}

declare module '../../core/modules/api.js' {
  interface FlatPreferences {
    showRuler: boolean;
  }
}
