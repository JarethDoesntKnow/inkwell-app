import type { Command } from '../../core/modules/api.js';
import { useStore } from '../../lib/store.js';

const s = useStore.getState;

export const commands: Command[] = [
  { id: 'app:theme', name: 'Toggle light/dark theme', category: 'App', run: () => s().setPrefs({ theme: s().prefs.theme === 'light' ? 'dark' : 'light' }) },
];
