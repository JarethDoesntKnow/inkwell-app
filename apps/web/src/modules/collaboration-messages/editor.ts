import { Plugin, PluginKey, type EditorState } from 'prosemirror-state';
import { Decoration, DecorationSet } from 'prosemirror-view';
import { relativePositionToAbsolutePosition, ySyncPluginKey } from 'y-prosemirror';
import type * as Y from 'yjs';
import { isRemote } from '../../kernel/editor/transactions.js';
import { decodeRel } from '../../kernel/sync/relativePosition.js';

export { newThread, readThread, threadMap, deleteMessage, type CommentMessage, type CommentThread } from './threads.js';

export interface ThreadAnchor {
  id: string;
  start: string;
  end: string;
  resolved?: boolean;
}
export const commentsKey = new PluginKey<{ deco: DecorationSet; threads: ThreadAnchor[]; focused: string | null }>('comments');

export function threadRange(state: EditorState, ydoc: Y.Doc, t: ThreadAnchor): { from: number; to: number } | null {
  const ys = ySyncPluginKey.getState(state);
  if (!ys?.binding) return null;
  const a = decodeRel(t.start);
  const b = decodeRel(t.end);
  if (!a || !b) return null;
  const type = ys.type as Y.XmlFragment;
  const from = relativePositionToAbsolutePosition(ydoc, type, a, ys.binding.mapping);
  const to = relativePositionToAbsolutePosition(ydoc, type, b, ys.binding.mapping);
  if (from == null || to == null || to < from) return null;
  return { from, to: Math.max(to, from) };
}

export function commentsPlugin(ydoc: Y.Doc) {
  const build = (state: EditorState, threads: ThreadAnchor[], focused: string | null) => {
    const decos: Decoration[] = [];
    for (const t of threads) {
      if (t.resolved) continue;
      const r = threadRange(state, ydoc, t);
      if (!r) continue;
      if (r.to > r.from) decos.push(Decoration.inline(r.from, r.to, { class: `comment-hl${t.id === focused ? ' focused' : ''}`, 'data-thread': t.id }));
      else decos.push(Decoration.widget(r.from, () => Object.assign(document.createElement('span'), { className: 'comment-pin', textContent: '💬' }), { key: 'cp' + t.id }));
    }
    return DecorationSet.create(state.doc, decos);
  };
  return new Plugin({
    key: commentsKey,
    state: {
      init: () => ({ deco: DecorationSet.empty, threads: [] as ThreadAnchor[], focused: null as string | null }),
      apply(tr, prev, _o, state) {
        const m = tr.getMeta(commentsKey);
        if (m) return { threads: m.threads ?? prev.threads, focused: m.focused !== undefined ? m.focused : prev.focused, deco: build(state, m.threads ?? prev.threads, m.focused !== undefined ? m.focused : prev.focused) };
        if (tr.docChanged) return { ...prev, deco: isRemote(tr) ? build(state, prev.threads, prev.focused) : prev.deco.map(tr.mapping, tr.doc) };
        return prev;
      },
    },
    props: {
      decorations: (s) => commentsKey.getState(s)?.deco,
    },
  });
}
