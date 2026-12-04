import * as Y from 'yjs';

export interface CommentMessage {
  id: string;
  author: string;
  authorName: string;
  text: string;
  ts: number;
  mentions: string[];
}
export interface CommentThread {
  id: string;
  start: string;
  end: string;
  lineId?: string;
  quote?: string;
  resolved?: boolean;
  createdAt: number;
  author: string;
  messages: CommentMessage[];
}

/**
 * A comment thread is a Y.Map of its fields plus `messages`, a Y.Array with one
 * item per message, so concurrent replies, deletions and resolutions merge.
 * Older threads were one JSON value; they still read, and become maps on their
 * first change (the server converts them on load too).
 */
export function newThread(fields: Omit<CommentThread, 'messages'>, messages: CommentMessage[] = []): Y.Map<unknown> {
  const map = new Y.Map<unknown>();
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) map.set(k, v);
  const arr = new Y.Array<unknown>();
  arr.push(messages);
  map.set('messages', arr);
  return map;
}

/** A thread as JSON, whichever form it is stored in. */
export function readThread(v: unknown): CommentThread | null {
  const t = (v instanceof Y.Map ? v.toJSON() : v) as CommentThread | null;
  return t && typeof t === 'object' && Array.isArray(t.messages) ? t : null;
}

/** The thread's map, converting an older JSON thread (with its messages and authors) first. */
export function threadMap(threads: Y.Map<unknown>, id: string): Y.Map<unknown> | null {
  const v = threads.get(id);
  if (v instanceof Y.Map) return v.get('messages') instanceof Y.Array ? v : null;
  const t = readThread(v);
  if (!t) return null;
  const { messages, ...fields } = t;
  const strip = <T extends object>(x: T) => { const { authorshipItem: _, ...rest } = x as T & { authorshipItem?: unknown }; return rest as T; };
  const map = newThread(strip(fields), messages.map(strip));
  threads.set(id, map);
  return map;
}

/** Delete one message (only its own item); a thread left without messages goes too. */
export function deleteMessage(threads: Y.Map<unknown>, threadId: string, messageId: string) {
  const doc = threads.doc;
  const run = () => {
    const map = threadMap(threads, threadId);
    const arr = map?.get('messages') as Y.Array<unknown> | undefined;
    if (!arr) return;
    const i = arr.toArray().findIndex((m) => (m as CommentMessage | null)?.id === messageId);
    if (i >= 0) arr.delete(i, 1);
    if (!arr.length) threads.delete(threadId);
  };
  if (doc) doc.transact(run); else run();
}
