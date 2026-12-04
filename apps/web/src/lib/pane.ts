import { createContext, useContext } from 'react';
import { allLeaves, useStore, type Tab } from './store.js';

/** The pane (leaf) a view is shown in, and its tab. */
export const PaneContext = createContext<{ leafId: string; tab: Tab } | null>(null);

const same = (a: Tab, b: Tab) => a.kind === b.kind && (a.docId || null) === (b.docId || null) && (a.ref || null) === (b.ref || null);

/**
 * A region name that stays unique on the page: when the same view is open in
 * several panes side by side, each copy's regions get the pane's number
 * ("Scenes (pane 2)"), so screen readers can tell them apart.
 */
export function usePaneLabel(outsidePane?: string): (base: string) => string {
  const pane = useContext(PaneContext);
  const suffix = useStore((s) => {
    if (!pane) return outsidePane ? ` (${outsidePane})` : '';
    const showing = allLeaves(s.layout).filter((l) => {
      const t = l.tabs.find((x) => x.id === l.active);
      return t && same(t, pane.tab);
    });
    if (showing.length < 2) return '';
    return ` (pane ${showing.findIndex((l) => l.id === pane.leafId) + 1})`;
  });
  return (base) => base + suffix;
}
