import { absolutePositionToRelativePosition, ySyncPluginKey } from 'y-prosemirror';
import type * as Y from 'yjs';
import { newId } from '@inkwell/shared/kernel';
import { currentLine } from '../../kernel/editor/lines.js';
import { encodeRel } from '../../kernel/sync/relativePosition.js';
import { acquire, release } from '../../kernel/sync/connections.js';
import { useStore } from '../../lib/store.js';
import { newThread } from './threads.js';

/** Create a comment thread anchored to the current selection (or line). */
export function addComment(initial = '') {
  const state = useStore.getState();
  const v = state.activeView;
  const id = state.activeDocId;
  const project = state.projects.find((p) => p.id === state.projectId);
  if (!v || !id) return state.toast('Open a script first.');
  if (!['owner', 'editor', 'commenter'].includes(project?.role || '')) return state.toast('You need commenter access to comment.', 'error');
  let { from, to } = v.state.selection;
  if (from === to) {
    const l = currentLine(v.state);
    if (l) {
      from = l.pos + 1;
      to = l.pos + 1 + l.node.content.size;
    }
  }
  const ys = ySyncPluginKey.getState(v.state);
  if (!ys?.binding) return;
  const type = ys.type as Y.XmlFragment;
  const start = encodeRel(absolutePositionToRelativePosition(from, type, ys.binding.mapping));
  const end = encodeRel(absolutePositionToRelativePosition(to, type, ys.binding.mapping));
  const l = currentLine(v.state);
  const quote = v.state.doc.textBetween(from, to, ' ').slice(0, 200);
  const c = acquire(`comments:${id}`);
  const tid = newId('t');
  const me = state.me!;
  c.ydoc.getMap('threads').set(tid, newThread({ id: tid, start, end, lineId: l?.node.attrs.id, quote, resolved: false, createdAt: Date.now(), author: me.id }, initial ? [{ id: newId('m'), author: me.id, authorName: me.name, text: initial, ts: Date.now(), mentions: [] }] : []));
  setTimeout(() => release(`comments:${id}`), 1000);
  useStore.setState({ focusedThread: tid });
  useStore.setState({ rightOpen: true, rightTab: 'comments', rightPayload: { version: 1, payload: {} } });
}
