import { registerFlatPreferences } from '../../core/modules/flatPreferences.js';
import { registerCommandGroup } from '../../core/modules/commandGroup.js';
import type { WebModule } from '../../core/modules/api.js';
import { chunkLoader } from '../../kernel/ui/retryChunk.js';
import { startLocalBackups } from './timer.js';

export const module: WebModule = {
  id: 'backups',
  register(api) {
    registerFlatPreferences(api, 'backups', { localBackupMinutes: 5 });
    registerCommandGroup(api, [
      { id: 'backups.app-backups', alias: 'app:backups', name: 'Open local backups', category: 'App', legacyOrder: 12 },
      { id: 'backups.app-export-account', alias: 'app:export-account', name: 'Export all my data (zip)', category: 'App', legacyOrder: 15 },
    ], () => import('./commandActions.js'));
    api.appEffects.add({ id: 'backups.timer', start: startLocalBackups });
    api.views.add({
      id: 'backups.local',
      aliases: ['backups'],
      version: 1,
      label: 'Local backups',
      icon: 'hard-drive-download',
      scope: 'application',
      title: () => 'Local backups',
      parse: () => undefined,
      defaultPayload: () => undefined,
      useWorkspaceBoundary: true,
      load: chunkLoader(() => import('./Backups.js'), ({ BackupsView }) => ({ default: BackupsView })),
    });
  },
};

declare module '../../core/modules/api.js' {
  interface LegacyTabKinds { backups: true }
}

declare module '../../core/modules/api.js' {
  interface FlatPreferences {
    localBackupMinutes: number;
  }
}
