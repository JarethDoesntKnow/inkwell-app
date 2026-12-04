import type { StatusContext } from '../../core/modules/api.js';
import { useStore } from '../../lib/store.js';
import { plural, screenTime } from '../../lib/format.js';

export default function PaginationStatus({ docId }: StatusContext) {
  const cursor = useStore(s => s.cursor);
  const showCursor = cursor && cursor.docId === docId;
  return <>
    {showCursor && <span className="item" aria-label={`Page ${cursor.page} of ${cursor.pages}`}>Page {cursor.page} / {cursor.pages}</span>}
    {showCursor && cursor.scene && <span className="item">Scene {cursor.scene}</span>}
    {showCursor && <span className="item">{plural(cursor.words, 'word')}</span>}
    {showCursor && <span className="item" data-tooltip="Estimated screen time (about one page per minute)">{screenTime(cursor.minutes)}</span>}
  </>;
}
