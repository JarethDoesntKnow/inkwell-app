import type { Command } from '../../core/modules/api.js';
import { useStore } from '../../lib/store.js';

const s = useStore.getState;

export const commands: Command[] = [
  { id: 'file:share', name: 'Share project / invite collaborators', category: 'File', run: () => s().set({ modal: { kind: 'share' } }) },
];
