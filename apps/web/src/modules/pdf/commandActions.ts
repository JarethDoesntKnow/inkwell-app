import type { Command } from '../../core/modules/api.js';
import { openView } from '../../kernel/navigation/panes.js';

export const commands: Command[] = [
  { id: 'view:preview', name: 'Open print preview (exact PDF pages)', category: 'View', hotkey: 'Mod-Alt-p', run: () => openView('preview', undefined, true) },
];
