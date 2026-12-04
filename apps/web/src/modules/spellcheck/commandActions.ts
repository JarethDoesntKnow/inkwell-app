import type { Command } from '../../core/modules/api.js';
import { useStore } from '../../lib/store.js';

const s = useStore.getState;

export const commands: Command[] = [
  { id: 'tool:spell', name: 'Toggle spellcheck', category: 'Tools', run: () => s().setPrefs({ spellcheck: s().prefs.spellcheck === 'off' ? 'inkwell' : 'off' }) },
];
