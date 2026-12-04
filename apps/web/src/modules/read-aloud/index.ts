import { registerFlatPreferences } from '../../core/modules/flatPreferences.js';
import { registerCommandGroup } from '../../core/modules/commandGroup.js';
import type { WebModule } from '../../core/modules/api.js';

export const module: WebModule = {
  id: 'read-aloud',
  requires: ['entities'],
  register(api) {
    registerFlatPreferences(api, 'read-aloud', { readAloudVoices: {} });
    registerCommandGroup(api, [
      { id: 'read-aloud.tool-readaloud', opensModal: true, alias: 'tool:readaloud', name: 'ReadAloud: play from cursor', category: 'Tools', legacyOrder: 84, hotkey: 'Mod-Alt-r' },
    ], () => import('./commandActions.js'));
    api.modules.add({ id: 'read-aloud', label: 'ReadAloud' });
    api.modals.add({
      id: 'read-aloud.playback', alias: 'readaloud', version: 1,
      parse(raw: unknown) {
        const docId = (raw as { docId?: unknown } | null)?.docId;
        if (typeof docId !== 'string') throw new Error('Invalid document ID');
        return { docId };
      },
      load: () => import('./ReadAloud.js'),
    });
  },
};

declare module '../../core/modules/api.js' {
  interface FlatPreferences {
    readAloudVoices: Record<string, { preset: string; voice?: string; rate?: number; pitch?: number }>;
  }
}
