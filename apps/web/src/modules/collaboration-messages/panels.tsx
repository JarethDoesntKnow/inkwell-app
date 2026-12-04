import { useEffect, useMemo, useRef, useState } from 'react';
import type * as Y from 'yjs';
import { Check, CornerDownLeft, RotateCcw, Trash2, X, MessageSquarePlus } from 'lucide-react';
import { newId } from '@inkwell/shared/kernel';
import { useDoc } from '../../kernel/sync/useDoc.js';
import { useYJson } from '../../lib/hooks.js';
import { useStore } from '../../lib/store.js';
import { api } from '../../lib/api.js';
import { focusLine } from '../../kernel/editor/registry.js';
import { addComment } from './commands.js';
import { type CommentMessage, type CommentThread, deleteMessage, readThread, threadMap } from './threads.js';

type Message = CommentMessage;
type Thread = CommentThread;

function timeAgo(ts: number) {
  const d = (Date.now() - ts) / 1000;
  if (d < 60) return 'just now';
  if (d < 3600) return `${Math.floor(d / 60)} min ago`;
  if (d < 86400) return `${Math.floor(d / 3600)} h ago`;
  return new Date(ts).toLocaleDateString();
}

function renderText(t: string) {
  const parts = t.split(/(@[\p{L}\p{N}_.-]+(?: [\p{Lu}][\p{L}]+)?)/u);
  return parts.map((p, i) => (p.startsWith('@') ? <span key={i} className="mention">{p}</span> : <span key={i}>{p}</span>));
}

/** Fetch the current member list (someone may have joined since the project was opened). */
let lastMembersFetch = 0;
async function refreshMembers(force = false) {
  const pid = useStore.getState().projectId;
  if (!pid || (!force && Date.now() - lastMembersFetch < 5000)) return;
  lastMembersFetch = Date.now();
  try {
    const r = await api<{ members: ReturnType<typeof useStore.getState>['members'] }>(`projects/${pid}/members`);
    useStore.setState({ members: r.members });
  } catch {
    /* keep the list we have */
  }
}

/** Textarea with @mention suggestions from project members. */
export function MentionInput({ onSubmit, placeholder, autoFocus, compact }: { onSubmit: (text: string, mentions: string[]) => void; placeholder: string; autoFocus?: boolean; compact?: boolean }) {
  const members = useStore((s) => s.members);
  const [text, setText] = useState('');
  const [sugg, setSugg] = useState<{ q: string; at: number } | null>(null);
  const [idx, setIdx] = useState(0);
  const ref = useRef<HTMLTextAreaElement>(null);
  const list = sugg ? members.filter((m) => m.name.toLowerCase().startsWith(sugg.q.toLowerCase()) || m.email.toLowerCase().startsWith(sugg.q.toLowerCase())).slice(0, 6) : [];
  const submit = async () => {
    if (!text.trim()) return;
    const body = text;
    setText('');
    // resolve mentions against the latest member list
    if (body.includes('@')) await refreshMembers(true);
    const all = useStore.getState().members;
    const mentions = all.filter((m) => body.toLowerCase().includes('@' + m.name.toLowerCase())).map((m) => m.id);
    onSubmit(body.trim(), mentions);
  };
  const pick = (m: (typeof members)[number]) => {
    if (!sugg) return;
    const before = text.slice(0, sugg.at);
    const after = text.slice(sugg.at + 1 + sugg.q.length);
    setText(`${before}@${m.name} ${after}`);
    setSugg(null);
    ref.current?.focus();
  };
  return (
    <div style={{ position: 'relative' }}>
      <textarea
        ref={ref}
        rows={compact ? 1 : 2}
        value={text}
        autoFocus={autoFocus}
        placeholder={placeholder}
        aria-label={placeholder}
        onChange={(e) => {
          const v = e.target.value;
          setText(v);
          const cur = e.target.selectionStart;
          const m = v.slice(0, cur).match(/@([\p{L}\p{N}_.-]*)$/u);
          setSugg(m ? { q: m[1], at: cur - m[0].length } : null);
          if (m && !sugg) void refreshMembers();
          setIdx(0);
        }}
        onKeyDown={(e) => {
          if (list.length && sugg) {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              setIdx((i) => (i + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length);
              return;
            }
            if (e.key === 'Enter' || e.key === 'Tab') {
              e.preventDefault();
              pick(list[idx]);
              return;
            }
            if (e.key === 'Escape') return setSugg(null);
          }
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            void submit();
          }
        }}
      />
      {sugg && list.length > 0 && (
        <div className="context-menu" style={{ position: 'absolute', bottom: '100%', left: 0, top: 'auto' }} role="listbox">
          {list.map((m, i) => (
            <button key={m.id} className="menu-item" role="option" aria-selected={i === idx} style={i === idx ? { background: 'var(--bg-active)' } : {}} onMouseDown={(e) => { e.preventDefault(); pick(m); }}>
              <span className="avatar" style={{ background: m.color, width: 18, height: 18, fontSize: 9 }}>{m.name[0]}</span> {m.name} <span className="faint">{m.email}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function CommentsPanel({ docId }: { docId: string }) {
  const conn = useDoc(`comments:${docId}`);
  const threadsMap = conn?.ydoc.getMap<unknown>('threads');
  const threads = useYJson<Record<string, unknown>>(threadsMap, {});
  const me = useStore((s) => s.me)!;
  const focused = useStore((s) => s.focusedThread);
  const project = useStore((s) => s.projects.find((p) => p.id === s.projectId));
  const [showResolved, setShowResolved] = useState(false);
  const canComment = ['owner', 'editor', 'commenter'].includes(project?.role || '');
  // The server lets authors, the project owner and admins delete messages and resolve threads.
  const moderator = project?.role === 'owner' || !!me.isAdmin;
  const [refused, setRefused] = useState<string | null>(null);
  const list = useMemo(() => Object.values(threads).flatMap((x) => { const t = readThread(x); return t ? [t] : []; }).filter((t) => showResolved || !t.resolved).sort((a, b) => a.createdAt - b.createdAt), [threads, showResolved]);
  useEffect(() => {
    // open thread from a notification link (?thread=)
    const t = new URLSearchParams(location.search).get('thread');
    if (t) useStore.setState({ focusedThread: t });
  }, []);
  useEffect(() => {
    if (focused) document.getElementById(`thread-${focused}`)?.scrollIntoView({ block: 'nearest' });
  }, [focused]);
  // Each change touches only its own item: a reply appends one message, resolving sets one field.
  const reply = (t: Thread, text: string, mentions: string[]) => {
    if (!threadsMap) return;
    (threadMap(threadsMap, t.id)?.get('messages') as Y.Array<unknown> | undefined)?.push([{ id: newId('m'), author: me.id, authorName: me.name, text, ts: Date.now(), mentions }]);
  };
  const resolve = (t: Thread, resolved: boolean) => {
    if (t.author !== me.id && !moderator) { setRefused(t.id); return; }
    if (threadsMap) threadMap(threadsMap, t.id)?.set('resolved', resolved);
  };
  return (
    <div className="panel">
      <div className="panel-tools">
        {canComment && (
          <button className="btn small primary" onClick={() => addComment()} data-tooltip="Comment on the selection or current line (Ctrl/Cmd+Alt+M)">
            <MessageSquarePlus size={13} /> Comment on selection
          </button>
        )}
        <span className="grow" />
        <label className="check" style={{ fontSize: 12 }}>
          <input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} /> Resolved
        </label>
      </div>
      {!list.length && <div className="empty">No comments. Select text in the script and press Ctrl/Cmd+Alt+M.</div>}
      {list.map((t) => (
        <div key={t.id} id={`thread-${t.id}`} className={`thread ${focused === t.id ? 'focused' : ''} ${t.resolved ? 'resolved' : ''}`} onClick={() => { useStore.setState({ focusedThread: t.id }); if (t.lineId) focusLine(docId, t.lineId); }}>
          {t.quote && <div className="quote">{t.quote}</div>}
          {t.messages.map((m) => (
            <div key={m.id} className="msg">
              <div className="meta">
                <strong style={{ color: 'var(--text)' }}>{m.authorName}</strong> {timeAgo(m.ts)}
                {(m.author === me.id || moderator) && (
                  <button className="icon-btn" style={{ width: 18, height: 18, marginLeft: 'auto' }} aria-label="Delete message" onClick={(e) => { e.stopPropagation(); if (threadsMap) deleteMessage(threadsMap, t.id, m.id); }}>
                    <Trash2 size={11} />
                  </button>
                )}
              </div>
              <div className="body">{renderText(m.text)}</div>
            </div>
          ))}
          {canComment && (
            <div style={{ padding: '4px 10px 10px' }} onClick={(e) => e.stopPropagation()}>
              <MentionInput placeholder={t.messages.length ? 'Reply… (@ to mention)' : 'Write a comment… (@ to mention)'} autoFocus={focused === t.id && !t.messages.length} onSubmit={(text, mentions) => reply(t, text, mentions)} compact />
              <div className="row" style={{ marginTop: 6 }}>
                <span className="faint" style={{ fontSize: 11 }}>
                  <CornerDownLeft size={10} /> to send
                </span>
                <span className="grow" />
                {t.resolved ? (
                  <button className="btn small" disabled={refused === t.id} onClick={() => resolve(t, false)}>
                    <RotateCcw size={12} /> Reopen
                  </button>
                ) : (
                  <button className="btn small" disabled={refused === t.id} onClick={() => resolve(t, true)}>
                    <Check size={12} /> Resolve
                  </button>
                )}
                {!t.messages.length && (t.author === me.id || moderator) && (
                  <button className="icon-btn" aria-label="Discard" onClick={() => threadsMap?.delete(t.id)}>
                    <X size={13} />
                  </button>
                )}
              </div>
              {refused === t.id && (
                <p className="faint" role="status" style={{ fontSize: 11, margin: '6px 0 0' }}>
                  Only the comment's author, the project owner or an admin can {t.resolved ? 'reopen' : 'resolve'} this thread.
                </p>
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

export function ChatPanel({ projectId }: { projectId: string }) {
  const conn = useDoc(`chat:${projectId}`);
  const arr = conn?.ydoc.getArray<Message>('messages');
  const msgs = useYJson<Message[]>(arr, []);
  const me = useStore((s) => s.me)!;
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [msgs.length]);
  return (
    <div className="chat">
      <div className="chat-list" aria-live="polite">
        {!msgs.length && <div className="empty">Project chat. Everyone with access to this project can read and write here.</div>}
        {msgs.map((m, i) => (
          <div key={m.id} className="msg">
            {(i === 0 || msgs[i - 1].author !== m.author || m.ts - msgs[i - 1].ts > 300000) && (
              <div className="meta">
                <strong style={{ color: 'var(--text)' }}>{m.authorName}</strong> {timeAgo(m.ts)}
              </div>
            )}
            <div className="body">{renderText(m.text)}</div>
          </div>
        ))}
        <div ref={end} />
      </div>
      <div className="chat-input">
        <div className="grow">
          <MentionInput placeholder="Message the team… (@ to mention)" onSubmit={(text, mentions) => arr?.push([{ id: newId('m'), author: me.id, authorName: me.name, text, ts: Date.now(), mentions }])} />
        </div>
      </div>
    </div>
  );
}
