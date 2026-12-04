import { Tags } from 'lucide-react';
import type { EditorView } from 'prosemirror-view';
import { openTagBubble } from './tagActions.js';

/** The Tag button in the script toolbar. */
export default function ToolbarTag({ context }: { docId: string; context?: unknown }) {
  const { view, canEdit } = (context ?? {}) as { view?: EditorView; canEdit?: boolean };
  if (!view || !canEdit) return null;
  return (
    <button type="button" className="btn small editor-tag-btn" aria-label="Tag" data-tooltip="Tag the selected words as a prop, cast, wardrobe… (Ctrl+Shift+G)" onMouseDown={(e) => e.preventDefault()} onClick={(e) => openTagBubble(view, e.currentTarget)}>
      <Tags size={14} /> <span>Tag</span>
    </button>
  );
}
