import type { Command } from '../../core/modules/api.js';
import { openView } from '../../kernel/navigation/panes.js';

export const commands: Command[] = [
  { id: 'app:backups', name: 'Open local backups', category: 'App', run: () => openView('backups', undefined) },
  { id: 'app:export-account', name: 'Export all my data (zip)', category: 'App', run: () => void (location.href = '/api/me/export') },
];
