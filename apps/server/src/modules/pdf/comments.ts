import type { PdfComment } from '@inkwell/shared/modules/pdf';
import { readDoc } from '../../collab.js';
import { readThreads } from '../../safeJson.js';

export function commentsFor(docId: string): PdfComment[] {
  return readThreads(readDoc(`comments:${docId}`))
    .filter((t) => !t.resolved && t.messages.length && t.lineId !== undefined)
    .map((t) => ({ lineId: t.lineId!, quote: t.quote, author: t.messages[0].authorName || 'Someone', text: t.messages[0].text, replies: t.messages.slice(1).map((m) => ({ author: m.authorName || 'Someone', text: m.text })) }));
}
