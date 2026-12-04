import type { Command } from '../../core/modules/api.js';
import { openView } from '../../kernel/navigation/panes.js';

export const commands: Command[] = [
  { id: 'view:characters', name: 'Open characters & locations database', category: 'View', run: () => openView('characters', undefined) },
];
