import type * as Y from 'yjs';

/** Called on load. The returned observer runs after validation on each update. */
export type DocumentObserver = (name: string, doc: Y.Doc) => (() => void) | void;
