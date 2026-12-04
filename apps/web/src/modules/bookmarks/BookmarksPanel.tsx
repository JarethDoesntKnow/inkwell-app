import { Bookmark, X } from 'lucide-react';
import { useDoc } from '../../kernel/sync/useDoc.js';
import { useYJson } from '../../lib/hooks.js';
import { focusLine } from '../../kernel/editor/registry.js';
import { toggleBookmark } from './commands.js';
import { useStore } from '../../lib/store.js';

export function BookmarksPanel({ docId }: { docId: string }) {
  const conn = useDoc(`doc:${docId}`);
  const map = conn?.ydoc.getMap<{ lineId: string; label: string; ts: number }>('bookmarks');
  const marks = useYJson<Record<string, { lineId: string; label: string; ts: number }>>(map, {});
  const list = Object.values(marks).sort((a, b) => a.ts - b.ts);
  return (
    <div className="panel">
      <div className="panel-tools">
        <button className="btn small" onClick={toggleBookmark}>
          <Bookmark size={13} /> Pin current line
        </button>
      </div>
      {!list.length && <div className="empty">No pins. Press Ctrl/Cmd+Alt+B to pin the current line.</div>}
      {list.map((b) => (
        <div key={b.lineId} className="list-item" onClick={() => focusLine(docId, b.lineId)}>
          <Bookmark size={14} />
          {/* The row's own control sits beside Remove, never around it. */}
          <span className="grow" style={{ fontSize: 13 }} role="button" tabIndex={0}>{b.label}</span>
          <button className="icon-btn" aria-label="Remove pin" onClick={(e) => { e.stopPropagation(); map?.delete(b.lineId); }}>
            <X size={13} />
          </button>
        </div>
      ))}
    </div>
  );
}

export default function BookmarksPanelEntry() {
  const id = useStore((s) => s.activeDocId);
  return id ? <BookmarksPanel docId={id} /> : null;
}
