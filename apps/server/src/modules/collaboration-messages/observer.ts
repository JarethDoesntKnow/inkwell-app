import type * as Y from 'yjs';
import { db } from '../../db.js';
import { readChat, readThreads } from '../../safeJson.js';
import type { DocumentObserver } from '../../kernel/sync/observer.js';

type NotificationSink = (userId: string, kind: string, title: string, body: string, link: string, actorId: string) => void;

export function createMessageObserver(notify: NotificationSink): DocumentObserver {
  return (name, doc) => {
    if (name.startsWith('comments:')) return watchComments(name, doc, notify);
    if (name.startsWith('chat:')) return watchChat(name, doc, notify);
  };
}

// A malformed message must not interrupt collaboration.
const contained = (what: string, fn: () => void) => () => {
  try { fn(); } catch (error) { console.error(`${what} notifications failed`, error); }
};

function watchComments(name: string, doc: Y.Doc, notify: NotificationSink) {
  const docId = name.slice('comments:'.length);
  const seen = new Set<string>();
  for (const t of readThreads(doc)) for (const m of t.messages) seen.add(m.id);
  return contained('comment', () => {
    const d = db.prepare('SELECT d.name, d.project_id, p.name AS pname FROM documents d JOIN projects p ON p.id = d.project_id WHERE d.id = ?').get(docId) as { name: string; project_id: string; pname: string } | undefined;
    if (!d) return;
    readThreads(doc).forEach((t) => {
      const participants = new Set(t.messages.map((m) => m.author));
      for (const m of t.messages) {
        if (seen.has(m.id)) continue;
        seen.add(m.id);
        const link = `/p/${d.project_id}/d/${docId}?thread=${t.id}`;
        for (const uid of m.mentions) if (uid !== m.author) notify(uid, 'mention', `${m.authorName || 'Someone'} mentioned you in ${d.name}`, m.text, link, m.author);
        for (const uid of participants) if (uid !== m.author && !m.mentions.includes(uid)) notify(uid, 'reply', `${m.authorName || 'Someone'} replied on ${d.name}`, m.text, link, m.author);
      }
    });
  });
}

function watchChat(name: string, doc: Y.Doc, notify: NotificationSink) {
  const projectId = name.slice('chat:'.length);
  let count = readChat(doc).length;
  return contained('chat', () => {
    const p = db.prepare('SELECT name FROM projects WHERE id = ?').get(projectId) as { name: string } | undefined;
    const arr = readChat(doc);
    for (const m of arr.slice(count)) for (const uid of m.mentions) if (uid !== m.author) notify(uid, 'chat', `${m.authorName || 'Someone'} mentioned you in ${p?.name || 'chat'}`, m.text, `/p/${projectId}?chat=1`, m.author);
    count = arr.length;
  });
}
