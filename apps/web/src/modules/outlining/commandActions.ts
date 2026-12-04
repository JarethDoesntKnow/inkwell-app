import type { Command } from '../../core/modules/api.js';
import { openView, openRight } from '../../kernel/navigation/panes.js';

export const commands: Command[] = [
  { id: 'view:cards', name: 'Open index cards', category: 'View', hotkey: 'Mod-Shift-k', run: () => openView('cards') },
  { id: 'view:cards-split', name: 'Open index cards beside script', category: 'View', run: () => openView('cards', undefined, true) },
  { id: 'view:canvas', name: 'Open free-form card canvas', category: 'View', run: () => openView('canvas') },
  { id: 'view:outline', name: 'Show outline', category: 'View', run: () => openRight('outline') },
];
