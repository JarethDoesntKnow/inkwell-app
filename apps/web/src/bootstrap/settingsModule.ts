import { createElement } from 'react';
import type { WebModule } from '../core/modules/api.js';
import { chunkLoader } from '../kernel/ui/retryChunk.js';

export const settingsModule: WebModule = {
  id: 'core.settings',
  register(api) {
    api.modals.add({
      id: 'core.settings', alias: 'settings', version: 1, useShellBoundary: true,
      parse(raw: unknown) {
        const section = (raw as { section?: unknown } | null)?.section;
        return { section: typeof section === 'string' ? section : undefined };
      },
      load: chunkLoader(
        () => import('./Settings.js'),
        ({ SettingsModal }) => ({ default: ({ value, onClose }) => createElement(SettingsModal, { ...value, onClose }) }),
      ),
    });
  },
};
