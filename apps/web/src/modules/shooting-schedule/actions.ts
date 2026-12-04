import { useLayoutEffect } from 'react';
import { findLeaf, useStore } from '../../lib/store.js';


export const names = { newDay: 'Add shoot day', moveStrip: 'Move schedule strips', review: 'Review schedule strips' } as const;
export type Action = keyof typeof names;
type Actions = Partial<Record<Action, () => void>>;
const actionsByTab = new Map<string, Actions>();

export function useScheduleActions(tabId: string | undefined, actions: Actions) {
  useLayoutEffect(() => {
    if (!tabId) return;
    actionsByTab.set(tabId, actions);
    return () => { if (actionsByTab.get(tabId) === actions) actionsByTab.delete(tabId); };
  }, [tabId, actions]);
}
export function activeScheduleAction(action: Action) {
  const state = useStore.getState();
  const tab = findLeaf(state.layout, state.activeLeaf)?.active;
  return tab ? actionsByTab.get(tab)?.[action] : undefined;
}
