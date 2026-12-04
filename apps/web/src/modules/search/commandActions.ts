import type { Command } from '../../core/modules/api.js';
import { useStore } from '../../lib/store.js';

const s = useStore.getState;

export const commands: Command[] = [
  { id: 'view:search', name: 'Search in project', category: 'View', hotkey: 'Mod-Shift-f', global: true, run: () => s().set({ leftOpen: true, leftTab: 'search' }) },
];
