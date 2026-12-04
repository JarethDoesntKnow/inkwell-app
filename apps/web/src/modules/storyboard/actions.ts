import { useLayoutEffect } from 'react';
import { findLeaf, useStore } from '../../lib/store.js';

export const names = {
  add: 'Add frame',
  duplicate: 'Duplicate frame',
  delete: 'Delete frame',
  restore: 'Restore frame',
  move: 'Move frame to shot',
  earlier: 'Move frame earlier',
  later: 'Move frame later',
  pdf: 'Export storyboard PDF',
  share: 'Manage storyboard share links',
} as const;

export type Action = keyof typeof names;
type Actions = Partial<Record<Action, () => void>>;
const panes = new Map<string, Actions>();

export function useStoryboardActions(tabId: string | undefined, actions: Actions) {
  useLayoutEffect(() => {
    if (!tabId) return;
    panes.set(tabId, actions);
    return () => { if (panes.get(tabId) === actions) panes.delete(tabId); };
  }, [tabId, actions]);
}

function active(action: Action) {
  const state = useStore.getState();
  const leaf = findLeaf(state.layout, state.activeLeaf);
  return leaf?.active ? panes.get(leaf.active)?.[action] : undefined;
}

export function hasAction(action: Action) { return !!active(action); }
export function runAction(action: Action) { active(action)?.(); }
