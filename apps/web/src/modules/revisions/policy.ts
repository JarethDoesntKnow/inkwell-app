import type { EditorState, Plugin, Transaction } from 'prosemirror-state';
import { trackTransaction, trackingPlugin } from './tracking.js';

/** The editor's revision mutation policy: the tracking plugin plus the dispatch filter. */
export interface TrackingPolicy {
  plugin: Plugin;
  /** In a revision draft, edits that would remove original text strike it instead. */
  apply(state: EditorState, tr: Transaction): Transaction;
}

export function createTrackingPolicy(current: () => string | null | undefined, onRefused: () => void): TrackingPolicy {
  return {
    plugin: trackingPlugin({ current: () => current() || null }),
    apply(state, tr) {
      const draft = current();
      if (!draft) return tr;
      return trackTransaction(state, tr, draft, onRefused) || tr;
    },
  };
}
