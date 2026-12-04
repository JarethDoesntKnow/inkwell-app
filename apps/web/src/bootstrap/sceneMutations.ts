import { createSceneMutations } from '../kernel/document/mutations.js';
import { useStore } from '../lib/store.js';
import { lockedByOther } from '#modules/locking';
import { sceneRevisionPolicy } from '#modules/revisions';

export const sceneMutations = createSceneMutations({
  actor: () => useStore.getState().me?.id || '',
  lockedByOther,
  onLockRefused: () => useStore.getState().toast('This scene has lines locked by a collaborator, so it can’t be changed here.', 'error'),
  revisions: sceneRevisionPolicy,
});
export const { sceneLockedByOther } = sceneMutations;
