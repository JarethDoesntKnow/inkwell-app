import { useStore } from '../../lib/store.js';
import { peek } from '../../kernel/sync/connections.js';
import { currentLine } from '../../kernel/editor/lines.js';
import { openPanel } from '../../core/modules/navigation.js';

const s = () => useStore.getState();

export function openBookmarks() {
  openPanel('bookmarks', {});
}

export function toggleBookmark() {
  const { activeView: v, activeDocId } = s();
  const c = activeDocId ? peek(`doc:${activeDocId}`) : undefined;
  if (!v || !c) return;
  const l = currentLine(v.state);
  if (!l) return;
  const m = c.ydoc.getMap<{ label: string; ts: number; user: string; lineId: string }>('bookmarks');
  const lid = l.node.attrs.id as string;
  if (m.has(lid)) {
    m.delete(lid);
    s().toast('Bookmark removed');
  } else {
    m.set(lid, { lineId: lid, label: l.node.textContent.slice(0, 60) || l.node.attrs.type, ts: Date.now(), user: s().me?.id || '' });
    s().toast('Bookmarked');
    openBookmarks();
  }
}

export const commands = [
  { id: 'view:bookmarks', run: openBookmarks },
  { id: 'edit:bookmark', run: toggleBookmark },
];
