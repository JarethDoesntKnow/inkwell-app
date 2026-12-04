import type { Command } from '../../core/modules/api.js';
import { useStore } from '../../lib/store.js';

const s = useStore.getState;

export const commands: Command[] = [
  { id: 'view:graph', name: 'Open graph view', category: 'View', hotkey: 'Mod-g', run: () => s().openTab({ kind: 'graph' }) },
];
