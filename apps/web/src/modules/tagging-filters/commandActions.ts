import type { Command } from '../../core/modules/api.js';
import { taggingFilterCommands } from './actions.js';
import { openTagPicker } from './tagPicker.js';

export const commands: Command[] = [
  { id: 'tool:tag-everywhere', name: 'Tag all occurrences of the selected text…', category: 'Tagger', run: openTagPicker },
  ...taggingFilterCommands,
];
