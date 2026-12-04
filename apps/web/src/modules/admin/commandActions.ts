import type { Command } from '../../core/modules/api.js';
import { navigate, onAdminPage } from '../../kernel/navigation/location.js';
import { useStore } from '../../lib/store.js';

const s = useStore.getState;

export const commands: Command[] = [
  { id: 'app:admin', name: 'Open administration (users, groups, server)', category: 'App', when: () => !!s().me?.isAdmin && !onAdminPage(), run: () => navigate('/admin') },
  { id: 'app:back-to-writing', name: 'Back to writing (leave administration)', category: 'App', when: () => onAdminPage(), run: () => navigate('/') },
];
