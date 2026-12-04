import type { Command } from '../../core/modules/api.js';
import { useStore } from '../../lib/store.js';

const s = useStore.getState;

export const commands: Command[] = [
  { id: 'app:goals', name: 'Writing goals and streaks', category: 'App', run: () => s().set({ modal: { kind: 'goals' } }) },
];
