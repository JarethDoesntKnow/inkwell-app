import type { Command } from '../../core/modules/api.js';
import { addComment } from './actions.js';
import { openRight } from '../../kernel/navigation/panes.js';

export const commands: Command[] = [
  { id: 'view:comments', name: 'Show comments', category: 'View', hotkey: 'Mod-Shift-m', run: () => openRight('comments') },
  { id: 'view:chat', name: 'Show project chat', category: 'View', run: () => openRight('chat') },
  { id: 'edit:comment', name: 'Add comment', category: 'Edit', hotkey: 'Mod-Alt-m', run: () => addComment() },
];
