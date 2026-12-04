import { openRight } from '../../kernel/navigation/panes.js';
import type { Command } from '../../core/modules/api.js';
import { useStore } from '../../lib/store.js';
import { decideRevisions, resumeTracking, startRevision, stopTracking } from './actions.js';

const s = useStore.getState;
export const commands: Command[] = [
    { id: 'rev:start', name: 'Start next revision color', category: 'Production', run: () => void startRevision() },
    { id: 'rev:pause', name: 'Pause revision tracking', category: 'Production', run: stopTracking },
    { id: 'rev:resume', name: 'Resume revision tracking', category: 'Production', run: () => void resumeTracking() },
    { id: 'rev:accept', name: 'Accept all revisions', category: 'Production', run: () => void decideRevisions('accept') },
    { id: 'rev:reject', name: 'Reject all revisions', category: 'Production', run: () => void decideRevisions('reject') },
    { id: 'rev:show-deleted', name: 'Toggle show deleted text', category: 'Production', run: () => s().setPrefs({ showDeleted: !s().prefs.showDeleted }) },
  { id: 'view:revisions', name: 'Show revisions', category: 'View', run: () => openRight('revisions') },
];
