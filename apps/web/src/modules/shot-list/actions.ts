import { useLayoutEffect } from 'react';
import { findLeaf, useStore } from '../../lib/store.js';

export const names = {
  reveal: 'Reveal shot in script', next: 'Next shot needing review', previous: 'Previous shot needing review',
  review: 'Mark shot reviewed', relink: 'Relink shot to selection', duplicate: 'Duplicate shot',
  delete: 'Delete shot', restore: 'Restore shot', earlier: 'Move shot earlier', later: 'Move shot later',
  csv: 'Export shot CSV', pdf: 'Export shot PDF', share: 'Manage shot share links',
} as const;
export type Action = keyof typeof names;
type Actions = Partial<Record<Action, () => void>>;
const panes = new Map<string, Actions>();

export function useShotActions(tabId: string | undefined, actions: Actions) {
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
