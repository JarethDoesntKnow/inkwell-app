import type { Command } from '../../core/modules/api.js';
import { useStore } from '../../lib/store.js';

const s = useStore.getState;

export const commands: Command[] = [
  { id: 'view:page-view', name: 'Toggle page view (page breaks)', category: 'View', run: () => s().setPrefs({ pageView: !s().prefs.pageView }) },
];
