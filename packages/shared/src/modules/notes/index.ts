import type * as Y from 'yjs';

/** Plain text of a notes document. */
export function ydocMarkdown(ydoc: Y.Doc): string {
  return ydoc.getText('md').toString();
}
